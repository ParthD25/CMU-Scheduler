"""Engine ops behind POST /api/engine (docs/API_CONTRACT.md §1-2). Pure: no HTTP, auth or database here.

`dispatch(body)` runs one op on a JSON body and returns the JSON response. Every op is stateless: the
browser sends the dataset JSON and the current assignments each time. Bad input raises PayloadError (400).
`dispatch(body, before_file=hook)`: the two ops that hand back files (`export` with a file, `school_bundle`) call
the hook with a chain event once the request is checked and before the file is built (round 6; api/engine.py
writes the activity log's entry there).
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import io
import json
import re
import time
from dataclasses import replace

import pandas as pd

from . import validator
from .limits import ENGINE_BUDGET_S, MAX_ITEMS, MAX_PROGRAMS, MAX_CORE_COURSES, MAX_MEETINGS, check_workload
from .balance import balance_weights, course_gap, uneven_reasons, uneven_summary
from .engine import (FIRE_REASON, FULL_REASON, STOPPED_REASON, TBA_LEFT_OUT, STOPPED_WARNING, UNMET, UNMET_SAVED_END, Settings,
                     _personal_cost, effective_seats,
                     tba_left_out_course,
                     proportional_targets, room_check, run)
from .exports import (
    assignments_workbook,
    cheat_sheet_workbook,
    conflict_sheets_workbook,
    import_rows,
    program_workbook,
    roster_entry_name,
    s3_rosters_workbook,
    schedule_workbook,
    section_capacity_workbook,
    section_roster_workbook,
    section_rosters_zip,
    section_students,
)
from .history import History
from .ingest import (
    EXEMPTION_ALIASES,
    PROGRAM_ALIASES,
    SECTION_ALIASES,
    SETTINGS_ALIASES,
    STUDENT_ALIASES,
    DERIVED_SOURCES,
    ImportReport,
    _derive_columns,
    _txt,
    load_exemptions,
    load_program_settings,
    load_programs,
    load_sections,
    load_students,
    normalize_andrew_id,
    normalize_course,
    placement_impact,
    read_table,
    suggest_mapping,
    validate_dataset,
)
from .metrics import friday_overlaps, hard_conflicts, over_max_events, section_report, student_report, summarize, target_occupancy, unresolved_times
from .models import DAY_NAMES, DAYS, EXEMPT_RULES, MINIS, NO_ROOM, Dataset, Meeting, PlacementGroup, Program, Schedule, Section, SoftConstraint, Student, Unplaced, build_may_fill, legacy_exemptions_note, parse_exempt_rule_key, repeated_groups_notes
from .occupancy import Occupancy
from .room_keep import parse_rows, protected_pairs
from .room_moves import APPLIES, DONE, Decision, moved_sections, over_moments, when_words, with_sheet_seats
from .preferences import PREF_VALUE, PREF_VALUE_MAX, PREFS_PER_STUDENT_MAX
from .overrides import (
    NO_MOVE_FIX, alternates_for, alternates_line, apply_move, fits_note, mark_missing_as_unplaced, preview_move,
    reconcile_requirements, review_refuses, section_loads, suggest_fix, TBA_ONLY_FIX, validate_schedule,
)
from .privacy import PII_COLUMNS, is_name_header, is_pii
from .rooms import (DATASET_ROOMS_MAX, MAX_ENROLLMENT_MAX, ROOM_NAME_MAX, duplicate_room_warnings, normalize_room,
                    room_overrides_from, room_sheet_from)
from .timeparse import fmt_time, parse_days, parse_mini, parse_time
from .xlsx import WorkbookTooLarge

FILE_KINDS = ("sections", "students", "programs", "program_settings", "exemptions")
ALIASES = {"sections": SECTION_ALIASES, "students": STUDENT_ALIASES, "programs": PROGRAM_ALIASES,
           "program_settings": SETTINGS_ALIASES, "exemptions": EXEMPTION_ALIASES}
REQUIRED_FIELDS = {"sections": ("course", "section", "days"), "students": ("andrew_id", "program"),
                   "programs": ("program", "course"), "program_settings": ("program",),
                   "exemptions": ("andrew_id", "course")}
MAX_FILE_BYTES = 3 * 1024 * 1024  # Vercel caps request bodies at ~4.5 MB in total
MAX_FIXES = 500
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
# Contract §1 Settings bounds (inclusive); out of range or wrong type -> 400 naming the key, no clamping.
SETTING_BOUNDS = {"weight_balance": (1, 30), "weight_over_capacity": (0, 100), "weight_mini": (0, 10),
                  "weight_long_day": (0, 10), "max_day_span_minutes": (240, 720), "weight_day_stack": (0, 10),
                  "weight_avoid_if": (0, 30), "seed": (0, 2147483647)}
INT_SETTINGS = {"max_day_span_minutes", "seed"}
# true / false settings: the rebalance pass
BOOL_SETTINGS = {"rebalance", "place_tba", "use_preferences"}  # place_tba: the term's TBA answer (2026-11-20). On a
# build (op_schedule) an absent place_tba means exclude (no answer = do not place in TBA); display and interaction ops
# keep include. use_preferences: the term's "Use students' preferred courses when nothing else decides" (2026-11-20, off
# by default)
# 2026-11-10: settings that no longer exist. "Allow seats over the max" (allow_over_capacity) seated students past a
# room as a last resort; the owner's rule removed it. An old client or a term's stored settings may still send it: it
# is accepted whatever its value and ignored, never a 400, like any unknown key.
RETIRED_SETTINGS = {"allow_over_capacity"}
BACK_TO_BACK_MINUTES = 10  # CMU passing time: 9:30-10:50 then 11:00 counts as back-to-back


class PayloadError(ValueError):
    """The request is malformed or can't be used (HTTP 400). The message is shown to the user."""


# ---------- JSON shapes ----------------------------------------------------------------------------------

def _str(x, limit=None) -> str:
    if not isinstance(x, str) or (limit is not None and len(x) > limit):
        raise TypeError
    return x


def _int(x) -> int:
    if isinstance(x, bool) or not isinstance(x, (int, float)) or x != int(x):
        raise TypeError
    return int(x)


def some(items, n=3) -> str:
    """The first ``n`` items, comma-joined, then "and N more" for the rest: the one shape every truncated list in a
    warning or a preflight line takes."""
    return ", ".join(items[:n]) + (f" and {len(items) - n} more" if len(items) > n else "")


def _list(x, limit: int = MAX_ITEMS) -> list:
    if not isinstance(x, list):
        raise TypeError
    if len(x) > limit:
        raise PayloadError(f"list exceeds {limit} entries")
    return x


def _program(p: dict) -> Program:
    # `sheet` (#111) is optional and at most 40 characters: load_programs cuts it to 40 before it is ever stored, so a
    # longer one here is a malformed payload, not a value to trim.
    return Program(_str(p["name"]), [_str(c) for c in _list(p["core_courses"], MAX_CORE_COURSES)], _int(p["core_unit_target"]),
                   _int(p["elective_units"]), _str(p["advisor_emails"]), _str(p["director_emails"]),
                   sheet=_str(p.get("sheet") or "", 40))


def program_to_json(p: Program) -> dict:
    # `sheet` only when set, so a dataset uploaded before #111 keeps its hash (dataset id).
    return {"name": p.name, "core_courses": list(p.core_courses), "core_unit_target": p.core_unit_target,
            "elective_units": p.elective_units, "advisor_emails": p.advisor_emails, "director_emails": p.director_emails,
            **({"sheet": p.sheet} if p.sheet else {})}


def _placement_groups_json(groups) -> list:
    return [{"id": g.id, "courses": list(g.courses), "programs": list(g.programs)} for g in groups]


def dataset_to_json(ds: Dataset) -> dict:
    """Dataset JSON v1 in a deterministic order (its hash is the dataset id). Never gender. Optional fields (room,
    room_capacity, max_enrollment, short_name, track, a meeting's own room and room_capacity) appear only when set, so
    an older dataset keeps its hash.

    ``records_max`` (round 9 review; validate sets it): the sections were read by this engine's ``load_sections``, so
    a section with no ``max_enrollment`` has none typed. A build (src/lib/rooms.ts withRoomCaps) then works every limit
    out again, even when no section has a typed max (a courses tab with no Max Enrollment column); without the marker
    that dataset read as one from before round 9, where an edited room only lowers the limit.

    ``meeting_rooms`` (round 2 re-review, 2026-10-31): a later meeting with no room of its own is in the section's room.
    Written only when such a meeting exists (so other datasets keep their hash); without it dataset_from_json reads
    those meetings as TBA, since a dataset stored before meetings kept their rooms dropped every later row's room."""
    out = {
        "v": 1,
        **({"records_max": True} if ds.records_max else {}),
        **({"meeting_rooms": True} if any(s.room and any(not m.room for m in s.meetings[1:])
                                          for s in ds.sections.values()) else {}),
        "sections": [section_to_json(s) for s in sorted(ds.sections.values(), key=lambda s: s.key)],
        "students": [
            {"andrew_id": a, "program": ds.students[a].program, "name": ds.students[a].name,
             **({"track": ds.students[a].track} if ds.students[a].track else {})}
            for a in sorted(ds.students)
        ],
        "programs": [program_to_json(ds.programs[p]) for p in sorted(ds.programs)],
        "exemptions": {a: sorted(cs) for a, cs in sorted(ds.exemptions.items())},
    }
    if ds.placements:
        out["placements"] = {a: dict(sorted(v.items())) for a, v in sorted(ds.placements.items())}
    if ds.placement_groups:
        out["placement_groups"] = _placement_groups_json(ds.placement_groups)
    if ds.soft_constraints:
        out["soft_constraints"] = [_soft_constraint_json(c) for c in ds.soft_constraints]
    if ds.rooms:  # round 11's room sheet rows (the app writes them at the convert), only when there are some
        out["rooms"] = [{"room": room, "seats": seats} for room, seats in ds.rooms]
    if ds.preferences:  # 2026-11-20 (the build plan 4): only when there are some, so every other dataset keeps its id
        out["preferences"] = {a: list(v) for a, v in sorted(ds.preferences.items())}
    if ds.exempt_rules:  # 2026-11-20 (either-or exemptions): per-cell key -> EXEMPT_WHOLE / EXEMPT_FIRST_ONLY, when set
        out["exempt_rules"] = {k: ds.exempt_rules[k] for k in sorted(ds.exempt_rules)}
    return out


def exempt_rules_from_json(raw) -> dict[str, str]:
    """A dataset's ``exempt_rules`` ({exempt_rule_key: EXEMPT_WHOLE | EXEMPT_FIRST_ONLY}; 2026-11-20, either-or
    exemptions, one answer per program and cell). A key whose value is neither word is left out (it falls back to
    EXEMPT_WHOLE in group_state); a value that is not a string, or a key that is not "program|course;course..."
    (models.parse_exempt_rule_key), is a TypeError (the caller's "not a valid dataset"). TS twin: store.ts checkDataset."""
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise TypeError
    out: dict[str, str] = {}
    for key, value in raw.items():
        if parse_exempt_rule_key(key) is None or not isinstance(value, str):
            raise TypeError
        if value in EXEMPT_RULES:
            out[key] = value
    return out


def preferences_from_json(raw) -> dict[str, list[str]]:
    """A dataset's ``preferences`` ({andrew id: [value, ...]}): at most PREFS_PER_STUDENT_MAX values per student, each
    a course number or a section key (PREF_VALUE) of at most PREF_VALUE_MAX characters. Anything else is a TypeError
    (the caller's "not a valid dataset" answer). Students with no value are left out."""
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise TypeError
    out: dict[str, list[str]] = {}
    for aid, values in raw.items():
        if not isinstance(aid, str) or not aid or len(aid) > 64 or not isinstance(values, list) \
                or len(values) > PREFS_PER_STUDENT_MAX:
            raise TypeError
        for v in values:
            if not isinstance(v, str) or len(v) > PREF_VALUE_MAX or not PREF_VALUE.match(v):
                raise TypeError
        if values:
            out[aid] = list(values)
    return out


def section_to_json(s: Section) -> dict:
    """One section of dataset JSON v1 (dataset_to_json; the room moves send the moved ones back, op_schedule)."""
    return {"course": s.course, "section": s.section, "title": s.title, "units": s.units, "mini": s.mini,
            "meetings": [{"days": m.days, "start": m.start, "end": m.end, **({"room": m.room} if m.room else {}),
                          **({"room_capacity": m.room_capacity} if m.room and m.room_capacity > 0 else {})}
                         for m in s.meetings],
            "capacity": s.capacity, "enrolled": s.enrolled, **({"room": s.room} if s.room else {}),
            **({"room_capacity": s.room_capacity} if s.room_capacity > 0 else {}),
            **({"max_enrollment": s.max_enrollment} if s.max_enrollment > 0 else {}),
            **({"short_name": s.short_name} if s.short_name else {})}


def _soft_constraint_json(c: SoftConstraint) -> dict:
    return {
        "kind": c.kind,
        "avoid_sections": list(c.avoid_sections),
        "if_courses": list(c.if_courses),
        "text": c.text,
        "programs": list(c.programs),
    }


def _soft_constraints_from_json(raw) -> list[SoftConstraint]:
    out: list[SoftConstraint] = []
    for c in _list(raw or [], 80):
        kind = _str(c["kind"], 40)
        if kind != "avoid_if":
            raise PayloadError("soft constraint kind must be 'avoid_if'")
        out.append(SoftConstraint(
            kind,
            tuple(_str(s, 40) for s in _list(c["avoid_sections"], 20)),
            tuple(_str(s, 40) for s in _list(c["if_courses"], 20)),
            _str(c.get("text") or "", 400),
            tuple(_str(p, 40) for p in _list(c.get("programs") or [], 20)),
        ))
    return out


def dataset_from_json(d) -> Dataset:
    try:
        if not isinstance(d, dict) or d.get("v") != 1:
            raise ValueError
        sections = {}
        for s in _list(d["sections"]):
            # round 2 review (2026-10-31, #114): a meeting's own room and seats (a row naming another room), optional
            meetings = [Meeting(_str(m["days"]), _int(m["start"]), _int(m["end"]), _str(m.get("room") or "", 80).strip(),
                                _int(m.get("room_capacity") or 0) if m.get("room") else 0)
                        for m in _list(s["meetings"], MAX_MEETINGS)]
            # round 2 re-review (2026-10-31, #114): with no `meeting_rooms` mark the later rows' rooms were dropped at
            # the convert, so their room is unknown (TBA), not the first row's (false pools until converted again)
            if d.get("meeting_rooms") is not True and _str(s.get("room") or "", 80).strip():
                meetings[1:] = [m if m.room else replace(m, room=NO_ROOM) for m in meetings[1:]]
            if s["mini"] not in MINIS or any(not m.days or set(m.days) - set(DAYS) or m.room_capacity < 0
                                           or not 0 <= m.start < m.end <= 1440 for m in meetings):
                raise ValueError
            room_capacity = _int(s.get("room_capacity") or 0)
            max_enrollment = _int(s.get("max_enrollment") or 0)  # round 9: the typed max, kept on its own
            # a negative max, seat count or room is not a number of seats (it made the seats-proportional targets
            # divide by zero)
            if room_capacity < 0 or max_enrollment < 0 or _int(s["capacity"]) < 0 or _int(s["enrolled"]) < 0:
                raise ValueError
            sec = Section(_str(s["course"]), _str(s["section"]), _str(s["title"]), _int(s["units"]), s["mini"],
                          meetings, _int(s["capacity"]), _int(s["enrolled"]), _str(s.get("room") or "", 80),
                          room_capacity=room_capacity, max_enrollment=max_enrollment,
                          short_name=" ".join(_str(s.get("short_name") or "", 40).split()))
            sections[sec.key] = sec
        students = {}
        for st in _list(d["students"]):
            if any(k.lower() in ("gender", "genders", "sex") for k in st):
                raise PayloadError("Gender is not used and must not be included")
            name = _str(st["name"], 120) if st.get("name") else ""
            track = _str(st["track"], 40) if st.get("track") else ""
            students[_str(st["andrew_id"])] = Student(st["andrew_id"], _str(st["program"]), name, track)
        programs = {p.name: p for p in map(_program, _list(d["programs"], MAX_PROGRAMS))}
        exemptions = {_str(a): {_str(c) for c in _list(cs)} for a, cs in d["exemptions"].items()}
        placements = {}
        raw_pl = d.get("placements") or {}
        if raw_pl and not isinstance(raw_pl, dict):
            raise TypeError
        for aid, groups in raw_pl.items():
            if not isinstance(groups, dict):
                raise TypeError
            placements[_str(aid)] = {_str(gid, 40): _str(choice, 40) for gid, choice in groups.items()}
        groups = []
        for g in _list(d.get("placement_groups") or [], 40):
            groups.append(PlacementGroup(_str(g["id"], 40), tuple(_str(c) for c in _list(g["courses"], 12)),
                                         tuple(_str(p) for p in _list(g.get("programs") or [], 20))))
        soft = _soft_constraints_from_json(d.get("soft_constraints"))
        # round 11: the Room capacity sheet's rows (Dataset.rooms), read since 2026-11-09 for the room moves
        sheet_rooms = _dataset_rooms(d.get("rooms"))
        preferences = preferences_from_json(d.get("preferences"))
        exempt_rules = exempt_rules_from_json(d.get("exempt_rules"))
    except PayloadError:
        raise
    except (KeyError, TypeError, ValueError, AttributeError, OverflowError):
        raise PayloadError("'dataset' is not a valid dataset (v1)") from None
    ds = Dataset(sections, students, programs, exemptions, placements, groups, soft,
                 records_max=d.get("records_max") is True, rooms=sheet_rooms, preferences=preferences,
                 exempt_rules=exempt_rules)
    try:
        check_workload(ds)
    except ValueError as exc:
        raise PayloadError(str(exc)) from None
    # Codex review of #144: a room only the Room capacity sheet seats is seated on the rows that name it, so every op
    # (the build's placement, the recommendations, the reports) counts the same seats
    return with_sheet_seats(ds)


def schedule_from_json(assignments, unplaced, ds: Dataset | None = None,
                       drop_unknown: bool = False) -> tuple[Schedule, list[str]]:
    """[[andrew_id, course, section_key, locked]] + [[andrew_id, course, reason]] -> (Schedule, dropped).

    With `ds`, rows naming an unknown student / section (or a section of another course) raise PayloadError,
    or with `drop_unknown` are skipped and listed in `dropped`.
    """
    sch, dropped = Schedule(), []
    try:
        for row in _list(assignments if assignments is not None else []):
            aid, course, key, locked = _list(row)
            if not all(isinstance(x, str) for x in (aid, course, key)) or not isinstance(locked, bool):
                raise TypeError
            if ds is not None and (aid not in ds.students or key not in ds.sections or ds.sections[key].course != course):
                if not drop_unknown:
                    raise PayloadError(f"assignment {aid} / {key} does not match the dataset")
                dropped.append(f"{aid} {key}")
                continue
            if (aid, course) in sch.assignments:
                raise PayloadError(f"duplicate assignment for {aid} / {course}")
            sch.assignments[(aid, course)] = key
            if locked:
                sch.locked.add((aid, course))
        for row in _list(unplaced if unplaced is not None else []):
            aid, course, reason = (_str(x) for x in _list(row))
            if ds is not None and aid not in ds.students:
                if not drop_unknown:
                    raise PayloadError(f"unplaced row for unknown student {aid}")
                continue
            sch.unplaced.append(Unplaced(aid, course, reason))
    except PayloadError:
        raise
    except (TypeError, ValueError):
        raise PayloadError("'assignments' must be [andrew_id, course, section_key, locked] rows and 'unplaced' "
                           "[andrew_id, course, reason] rows") from None
    return sch, dropped


def schedule_to_json(sch: Schedule) -> tuple[list, list]:
    return ([[a, c, k, (a, c) in sch.locked] for (a, c), k in sorted(sch.assignments.items())],
            [[u.andrew_id, u.course, u.reason] for u in sch.unplaced])


def settings_from_json(d, place_tba_default: bool = True) -> Settings:
    """Settings with the contract's bounds; missing keys take the default, unknown keys (RETIRED_SETTINGS among them)
    are ignored. `place_tba_default` (2026-11-20 external review): the value used when the wire omits place_tba. The
    build op (op_schedule) passes False, so no answer on the wire means exclude (place nobody new in a class with no set
    time); display and interaction ops keep the neutral include default (True)."""
    if d is None:
        d = {}
    if not isinstance(d, dict):
        raise PayloadError("'settings' must be an object")
    out = {}
    for key, value in d.items():
        if key in SETTING_BOUNDS:
            lo, hi = SETTING_BOUNDS[key]
            ok = isinstance(value, (int, float)) and not isinstance(value, bool) and lo <= value <= hi
            if ok and key in INT_SETTINGS:
                ok = float(value).is_integer()
            if not ok:
                kind = "an integer" if key in INT_SETTINGS else "a number"
                raise PayloadError(f"setting '{key}' must be {kind} from {lo} to {hi}")
            out[key] = int(value) if key in INT_SETTINGS else value
        elif key in RETIRED_SETTINGS:  # accepted whatever its value, and dropped
            continue
        elif key in BOOL_SETTINGS:
            if not isinstance(value, bool):
                raise PayloadError(f"setting '{key}' must be true or false")
            out[key] = value
    out.setdefault("place_tba", place_tba_default)
    return Settings(**out)


def _records(df: pd.DataFrame) -> list[dict]:
    return json.loads(df.to_json(orient="records")) if len(df) else []


# round 10 (L1): the fix for a request the build never tried before its time limit: no search, the way on
STOPPED_FIX = {"kind": "none", "text": "Not tried: the build stopped at the time limit. Build again with fewer programs."}
# 2026-11-20 (the TBA question): the fix for a request the build left out because its course has no set time and the
# term answered "no". No search: the only way on is a person's own choice.
TBA_FIX = TBA_ONLY_FIX  # the same words as a fix whose course has no section the build may fill
# 2026-11-22: the fix for a requirement the build left with no course and no row (engine.UNMET, _list_unmet). No search:
# the search reads seats and clashes only, so it could offer a section of a course that is a second course of another
# requirement ("assign it in Review", which Review refuses), or "unlock and re-run" where a new build writes the same
# row (QUESTIONS.md, question 4). Round 2: no advice either. The row's reason states facts only, and whether a hand
# change is accepted is Review's to say (the first text here, "The reason says what to do in Review", promised what
# the reason could not).
UNMET_FIX = {"kind": "none", "text": "Left for a person. The build adds no course for this requirement."}
# Round 4 (review, 2026-11-22): the fix for the row a saved hand change writes for a requirement it left with no course
# and no row (overrides.reconcile_requirements, engine.UNMET_SAVED_END). No search, for the same reasons; and no build
# wrote the row, so it says nothing about what a build adds.
UNMET_SAVED_FIX = {"kind": "none", "text": "Left for a person. The saved change added no course for this requirement."}


def _reports(ds: Dataset, sch: Schedule, settings: Settings) -> dict:
    sections = _records(section_report(ds, sch, place_tba=settings.place_tba))
    # round 10 (L1): the section loads and each student's sections worked out once for every row's fix, not once per
    # row (a build stopped at its time limit can list thousands of rows, and the answer must fit in what is left)
    counts = sch.section_counts()
    placed: dict[str, dict[str, str]] = {}
    for (aid, course), key in sch.assignments.items():
        placed.setdefault(aid, {})[course] = key
    occ = Occupancy(ds)  # the seat rule once for every row's fix (a full conflict-free section is no fix)
    # an UNMET row is found anywhere in the reason, not only at its start: the browser puts a released Master row's
    # clash in front of the engine's words (build-schedule-seed.ts markReleasedUnplaced)
    return {
        "summary": summarize(ds, sch, settings).as_dict(),
        "section_report": [{"key": f"{r['course']} {r['section']}", **r} for r in sections],
        "student_report": _records(student_report(ds, sch, settings)),
        # round 6 (review, 2026-11-22): the TBA fix says to place the student by hand, so a course Review refuses them
        # (exempt, or a second course of one requirement) gets the plain fix instead, as suggest_fix gives it
        "suggest_fix": [dict(STOPPED_FIX) if u.reason == STOPPED_REASON
                        else (dict(TBA_FIX) if not review_refuses(ds, u.andrew_id, u.course, placed.get(u.andrew_id, {}))
                              else {**NO_MOVE_FIX, "alternates": []}) if u.reason.endswith(TBA_LEFT_OUT)
                        else dict(UNMET_SAVED_FIX) if f"{UNMET}:" in u.reason and UNMET_SAVED_END in u.reason
                        else dict(UNMET_FIX) if f"{UNMET}:" in u.reason
                        else suggest_fix(ds, sch, u.andrew_id, u.course, counts=counts, placed=placed.get(u.andrew_id, {}),
                                         occ=occ, place_tba=settings.place_tba)
                        for u in sch.unplaced],
    }


def _diff_counts(before: dict, after: dict) -> dict:
    return {"changed": sum(1 for k in before.keys() & after.keys() if before[k] != after[k]),
            "added": len(after.keys() - before.keys()), "removed": len(before.keys() - after.keys())}


def _ms(since: float) -> float:
    return round((time.perf_counter() - since) * 1000, 1)


def _state(body: dict) -> tuple[Dataset, Schedule, Settings]:
    ds = dataset_from_json(body.get("dataset"))
    sch, _ = schedule_from_json(body.get("assignments"), body.get("unplaced"), ds)
    return ds, sch, settings_from_json(body.get("settings"))


def _student_course(body: dict, ds: Dataset) -> tuple[str, str]:
    aid, course = body.get("andrew_id"), body.get("course")
    if not isinstance(aid, str) or aid not in ds.students:
        raise PayloadError("unknown student")
    if not isinstance(course, str) or not ds.sections_for(course):
        raise PayloadError(f"course {course!r} has no sections in this dataset")
    return aid, course


def _scope(body: dict, ds: Dataset, sch: Schedule) -> set[str]:
    """Students this schedule covers: the run's programs ([] = all) plus anyone who already has a row."""
    programs = set(_programs(body.get("programs"), ds))
    return ({a for a, s in ds.students.items() if not programs or s.program in programs}
            | {a for a, _ in sch.assignments} | {u.andrew_id for u in sch.unplaced})


# ---------- validate ------------------------------------------------------------------------------------

OLE_MAGIC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"  # a Compound File: an old .xls, or a workbook saved with a password


def _decode_file(key: str, spec) -> io.BytesIO:
    """A {name, data} file spec -> BytesIO named after the file. Every refusal names the file (several slots take
    files, so "this file" alone would not say which)."""
    if not isinstance(spec, dict) or not isinstance(spec.get("data"), str):
        raise PayloadError(f"file '{key}' must be an object with 'name' and base64 'data'")
    name = str(spec.get("name") or f"{key}.csv")
    if not name.lower().endswith((".csv", ".xlsx", ".xlsm", ".xls")):
        raise PayloadError(f"{name}: file '{key}' must be .csv or .xlsx")
    try:
        raw = base64.b64decode(spec["data"], validate=True)
    except (binascii.Error, ValueError) as exc:
        raise PayloadError(f"{name}: file '{key}' is not valid base64") from exc
    if len(raw) > MAX_FILE_BYTES:
        raise PayloadError(f"{name}: file '{key}' is larger than {MAX_FILE_BYTES // (1024 * 1024)} MB")
    if name.lower().endswith((".xlsx", ".xlsm", ".xls")):
        if not raw:
            raise PayloadError(f"{name}: this file is empty")
        if raw[:8] == OLE_MAGIC:
            raise PayloadError(f"{name}: this file is password-protected or an old .xls; remove the password or save "
                               "it as .xlsx")
        if raw[:2] != b"PK":  # round 2 audit (F): an .xls name too; it is read as .xlsx (ingest.read_table) or not at all
            raise PayloadError(f"{name}: this isn't a real Excel file; save it as .xlsx and try again")
    bio = io.BytesIO(raw)
    bio.name = name  # read_table picks CSV vs Excel from the name
    return bio


MAX_ISSUES = 200  # per file (and for the cross-file warnings): a 50,000-row file of bad rows stays a small response


def _about(mark: dict) -> dict:
    """An inventory mark (ImportReport.inventory_note) as an Issue's ``about``: the kind, and the section, room and
    section keys only when the mark has them."""
    out: dict = {"kind": mark["kind"]}
    if mark.get("section"):
        out["section"] = mark["section"]
    if mark.get("room"):
        out["room"] = mark["room"]
    if mark.get("sections"):
        out["sections"] = list(mark["sections"])
    return out


def _issues(kind: str | None, messages: list[str], inventory: list[dict] | None = None) -> list[dict]:
    """'sections row 4: bad days' -> {file, row: 4, message: 'bad days'}; the first 200, then one 'and N more'.
    2026-11-20: a line the reader marked as about one section's inventory (``inventory``, matched on the whole line
    before its 'X row N:' prefix is taken off) also carries ``about`` (src/lib/warning-fold.ts)."""
    marks = {m["message"]: m for m in inventory or ()}
    out = []
    for msg in messages[:MAX_ISSUES]:
        m = re.match(r"^[\w ]+? row (\d+): ", msg)
        issue = {"file": kind, "row": int(m.group(1)) if m else None, "message": msg[m.end():] if m else msg}
        if msg in marks:
            issue["about"] = _about(marks[msg])
        out.append(issue)
    if len(messages) > MAX_ISSUES:
        out.append({"file": kind, "row": None, "message": f"and {len(messages) - MAX_ISSUES} more"})
    return out


def _parse_sample(fld: str, value) -> str:
    """How one cell parses for a scheduler field ('?' if it doesn't)."""
    if _txt(value) == "":
        return ""
    text = _txt(value)
    try:
        if fld in ("start", "end"):
            return fmt_time(parse_time(value))
        if fld == "time":
            return "–".join(fmt_time(parse_time(t)) for t in re.split(r"\s*[-–]\s*", text, maxsplit=1))
        if fld in ("units", "capacity", "enrolled", "core_unit_target", "elective_units"):
            return str(int(float(text)))
        return {"course": normalize_course, "days": parse_days, "mini": parse_mini, "andrew_id": normalize_andrew_id,
                "section": str.upper, "program": str.upper}.get(fld, str)(text)
    except (ValueError, TypeError):
        return "?"


def _prepare(kind: str, spec, user_mapping: dict | None, fixes: list[dict]):
    """Decode, fix, derive, map and PII-strip one file -> (DataFrame or None, FileReport, mapping, ImportReport)."""
    bio = _decode_file(kind, spec)
    report = {"kind": kind, "filename": bio.name, "sheet": None, "rows": 0, "columns": [], "mapping": {},
              "missing": [], "dropped_pii": [], "errors": [], "warnings": []}
    rep = ImportReport()
    try:
        raw = read_table(bio, derive=False)  # xlsx.check_workbook refuses an oversized .xlsx before parsing it
        if bio.name.lower().endswith((".xlsx", ".xlsm", ".xls")):
            bio.seek(0)
            report["sheet"] = str(pd.ExcelFile(bio).sheet_names[0])
    except Exception as exc:  # an unreadable file is a content problem, not a bad request
        # our own size limits are safe to show; any other reader error is one generic line
        too_big = isinstance(exc, WorkbookTooLarge) or (isinstance(exc, ValueError) and str(exc).startswith("spreadsheet "))
        rep.errors.append(f"{bio.name}: {exc}" if too_big else f"could not read {bio.name}; save it as .csv or .xlsx and try again")
        return None, report, {}, rep

    excluded = set()
    for fx in fixes:
        idx = fx["row"] - 2
        if idx not in raw.index:
            raise PayloadError(f"fix: {kind} row {fx['row']} is not in the file")
        if fx.get("exclude"):
            excluded.add(idx)
        elif fx["column"] not in raw.columns:
            raise PayloadError(f"fix: {kind} has no column {fx['column']!r}")
        else:
            raw.at[idx, fx["column"]] = fx["value"]
    raw = raw.drop(index=sorted(excluded))

    df = _derive_columns(raw.copy())
    derived = [c for c in df.columns if c not in raw.columns]
    aliases = ALIASES[kind]
    suggested = suggest_mapping(df.columns, aliases, derived)
    mapping = {f: m["column"] for f, m in suggested.items() if m["column"]}
    match = {f: m["match"] for f, m in suggested.items()}
    for fld, col in (user_mapping or {}).items():
        if fld not in aliases:
            continue
        if col == "":
            mapping.pop(fld, None)
        elif col in df.columns:
            mapping[fld], match[fld] = col, "derived" if col in derived else "auto"
        else:
            rep.warnings.append(f"mapping: column {col!r} is not in this file, so {fld} was matched automatically")
    # per-person files: email/birth/gender/… headers; students keep Name / First / Last for display
    pii = is_pii if kind in ("students", "exemptions") else PII_COLUMNS.__contains__
    dropped = [
        c for c in raw.columns
        if pii(c) and c not in mapping.values() and not (kind == "students" and is_name_header(c))
    ]
    df = df.drop(columns=dropped)

    feeds: dict[str, list[str]] = {}  # original column -> fields it feeds
    col_match: dict[str, str] = {}
    for fld, col in mapping.items():
        sources = [s for s in DERIVED_SOURCES.get(col, ()) if s in raw.columns] if col in derived else [col]
        for src in sources:
            feeds.setdefault(src, []).append(fld)
            col_match[src] = "derived" if col in derived else match[fld]
    first = df.iloc[0] if len(df) else None
    for col in raw.columns:
        if col in dropped:
            continue
        fields = feeds.get(col, [])
        shown = first is not None
        report["columns"].append({
            "name": col, "sample": _txt(first[col]) if shown else "",
            "field": fields[0] if fields else None, "match": col_match.get(col, "ignored"),
            # parse the column that actually feeds each field (the derived one for Subject / Mtg Pattern)
            "parsed": " · ".join(_parse_sample(f, first[mapping[f]]) for f in fields) if shown else "",
        })
    missing = [f for f in REQUIRED_FIELDS[kind] if f not in mapping]
    if kind == "sections" and "time" not in mapping:
        missing += [f for f in ("start", "end") if f not in mapping]
    report.update(rows=len(df), mapping=mapping, missing=missing, dropped_pii=dropped)
    return df, report, mapping, rep


def _check_validate_body(body: dict) -> tuple[dict, dict, list, list | None]:
    files = body.get("files")
    if not isinstance(files, dict):
        raise PayloadError("'files' must be an object")
    unknown = sorted(set(files) - set(FILE_KINDS))
    if unknown:
        raise PayloadError(f"unknown file key(s): {', '.join(unknown)}")
    fallback = body.get("fallback_programs")
    missing = [k for k in ("sections", "students") if k not in files]
    if "programs" not in files and fallback is None:
        missing.append("programs")
    if missing:
        raise PayloadError(f"missing required file(s): {', '.join(missing)}")
    mapping = body.get("mapping") or {}
    if not (isinstance(mapping, dict) and set(mapping) <= set(FILE_KINDS) and all(
            isinstance(m, dict) and all(isinstance(k, str) and isinstance(v, str) for k, v in m.items())
            for m in mapping.values())):
        raise PayloadError("'mapping' must be {file kind: {field: column}}")
    fixes = body.get("fixes") or []
    if not isinstance(fixes, list) or len(fixes) > MAX_FIXES or not all(
            isinstance(f, dict) and f.get("file") in FILE_KINDS and isinstance(f.get("row"), int)
            and not isinstance(f.get("row"), bool)
            and (f.get("exclude") is True or (isinstance(f.get("column"), str) and isinstance(f.get("value"), str)))
            for f in fixes):
        raise PayloadError(f"'fixes' must be up to {MAX_FIXES} {{file, row, column, value}} or {{file, row, exclude: true}}")
    if fallback is not None:
        try:
            fallback = {p.name: p for p in map(_program, _list(fallback, MAX_PROGRAMS))}
        except (KeyError, TypeError, ValueError, AttributeError, OverflowError):
            raise PayloadError("'fallback_programs' must be a list of programs") from None
    return files, mapping, fixes, fallback


def _merge_fallback_programs(programs: dict[str, Program], fallback: dict[str, Program]) -> dict[str, Program]:
    """The programs file's programs with the term's cores on file merged in (2026-11-05): a program only on file
    comes whole; one in both keeps the file's cores first, then the fallback's it lacks, the file's sheet and settings
    where set, else the fallback's. The file's own order first, then the fallback's additions."""
    out: dict[str, Program] = {}
    for name, p in programs.items():
        f = fallback.get(name)
        if f is None:
            out[name] = p
            continue
        cores = list(p.core_courses)
        for c in f.core_courses:
            if c not in cores:
                cores.append(c)
        out[name] = Program(name, cores, p.core_unit_target or f.core_unit_target, p.elective_units or f.elective_units,
                            p.advisor_emails or f.advisor_emails, p.director_emails or f.director_emails,
                            sheet=p.sheet or f.sheet)
    for name, f in fallback.items():
        if name not in out:
            out[name] = f
    return out


def op_validate(body: dict) -> dict:
    files, mappings, fixes, fallback = _check_validate_body(body)
    prepared = {k: _prepare(k, files[k], mappings.get(k), [f for f in fixes if f["file"] == k])
                for k in FILE_KINDS if k in files}

    def load(kind, loader, *args):
        df, _, mapping, rep = prepared[kind]
        return loader(df, *args, rep, mapping) if df is not None else None

    sections = load("sections", load_sections) or {}
    students = load("students", load_students) or {}
    programs = (load("programs", load_programs, None) or {}) if "programs" in prepared else dict(fallback)
    if "programs" in prepared and fallback:
        # 2026-11-05 (the owner's upload lifecycle rule): the browser sends the term's cores on file as the fallback
        # whenever no Curriculum map was dropped, even when the convert filled the programs slot from the Conflict
        # Sheets' seminar cores or the Students tab's extra cores alone. Those rows are a handful of courses, not a
        # program's core list, so the cores on file are merged in: a program the file lacks comes whole from the
        # fallback; one in both keeps the file's cores plus the fallback's, and the fallback's settings where the file
        # has none. A Curriculum map in the slot (no fallback sent) stays the whole truth.
        programs = _merge_fallback_programs(programs, fallback)
    if "program_settings" in prepared:
        load("program_settings", load_program_settings, programs)
    exemptions = (load("exemptions", load_exemptions) or {}) if "exemptions" in prepared else {}
    try:
        placements = {}
        raw_pl = body.get("placements") or {}
        if raw_pl and not isinstance(raw_pl, dict):
            raise TypeError
        for aid, groups in raw_pl.items():
            if not isinstance(groups, dict):
                raise TypeError
            placements[_str(aid)] = {_str(gid, 40): _str(choice, 40) for gid, choice in groups.items()}
        placement_groups = []
        for g in _list(body.get("placement_groups") or [], 40):
            placement_groups.append(PlacementGroup(
                _str(g["id"], 40),
                tuple(_str(c) for c in _list(g["courses"], 12)),
                tuple(_str(p) for p in _list(g.get("programs") or [], 20)),
            ))
        soft_constraints = _soft_constraints_from_json(body.get("soft_constraints"))
        preferences = preferences_from_json(body.get("preferences"))  # 2026-11-20 (the build plan 4)
    except PayloadError:
        raise
    except (KeyError, TypeError, ValueError, AttributeError, OverflowError):
        raise PayloadError("placements, placement_groups, soft_constraints and preferences must match the dataset v1 "
                           "shape") from None
    # round 9 review: these sections came through load_sections, so the dataset records the typed max
    ds = Dataset(sections, students, programs, exemptions, placements, placement_groups, soft_constraints,
                 records_max=True, preferences=preferences)

    reports = []
    for kind, (_, report, _, rep) in prepared.items():
        report["errors"], report["warnings"] = _issues(kind, rep.errors), _issues(kind, rep.warnings, rep.inventory)
        reports.append(report)
    cross = validate_dataset(ds)
    errors = [i for r in reports for i in r["errors"]] + _issues(None, cross.errors)
    warnings = [i for r in reports for i in r["warnings"]] + _issues(None, cross.warnings)
    ok = not errors
    by_program: dict[str, int] = {}
    for s in students.values():
        by_program[s.program] = by_program.get(s.program, 0) + 1
    out = {
        "ok": ok,
        "dataset": dataset_to_json(ds) if ok else None,
        "practice": not exemptions,
        "reports": reports,
        "errors": errors,
        "warnings": warnings,
        # #119: per student, a placement the curriculum map makes moot and what each policy would do (office decides)
        "placement_impact": placement_impact(ds) if not cross.errors else [],
        "counts": {"students": len(students), "programs": len(programs), "courses": len(ds.courses()),
                   "sections": len(sections), "exemptions": sum(len(c) for c in exemptions.values()),
                   "students_by_program": dict(sorted(by_program.items()))},
    }
    return out


# ---------- schedule / report ---------------------------------------------------------------------------

def _programs(value, ds: Dataset) -> list[str]:
    if value is None:
        return []
    if not isinstance(value, list) or not all(isinstance(p, str) for p in value):
        raise PayloadError("'programs' must be a list of program codes")
    programs = sorted({p.strip().upper() for p in value if p.strip()})
    unknown = [p for p in programs if p not in ds.programs]
    if unknown:
        raise PayloadError(f"unknown program(s): {', '.join(unknown)}")
    return programs


def _dataset_rooms(raw) -> list[tuple[str, int]]:
    """A stored dataset's room sheet rows as the room moves read them: [(room, seats)] in order. Only the list itself
    is checked (a list of at most DATASET_ROOMS_MAX rows); a row the moves cannot use (no name with a letter or digit,
    seats that are not a whole number from 1 to MAX_ENROLLMENT_MAX, a room already listed keeps the smaller seats) is skipped, never refused
    (review finding: store.ts keeps any trimmed name of 1 to 80 characters, so the strict convert-time reader,
    rooms.room_sheet_from, would turn every schedule and report op on such a term into a 400; before 2026-11-09 the
    engine ignored the rows)."""
    if raw is None:
        return []
    if not isinstance(raw, list) or len(raw) > DATASET_ROOMS_MAX:
        raise PayloadError(f"'dataset.rooms' must be a list of at most {DATASET_ROOMS_MAX} {{room, seats}}")
    out: list[tuple[str, int]] = []
    index: dict[str, int] = {}
    for item in raw:
        room = item.get("room") if isinstance(item, dict) else None
        seats = item.get("seats") if isinstance(item, dict) else None
        if not isinstance(room, str) or len(room) > ROOM_NAME_MAX:
            continue
        if isinstance(seats, bool) or not isinstance(seats, int) or not 1 <= seats <= MAX_ENROLLMENT_MAX:
            continue
        key = normalize_room(room)
        if not key:
            continue
        at = index.get(key)
        if at is not None:
            if seats < out[at][1]:
                out[at] = (out[at][0], seats)
            continue
        index[key] = len(out)
        out.append((room.strip(), seats))
    return out


# PR 4b-1: the room decisions a term keeps (src/lib/room-decisions.ts ROOM_DECISIONS_MAX)
ROOM_DECISIONS_MAX = 1000


def decisions_from_json(raw) -> list[Decision]:
    """The room decisions a build or a room check is given (Term.roomDecisions as the app sends them, snake_case):
    [{section, days, start, end, mini, from_room, to_room, unit?}], at most ROOM_DECISIONS_MAX. Each id is worked out
    again from its fields (room_moves.decision_id), never read. 400 for anything else."""
    if raw is None:
        return []
    if not isinstance(raw, list) or len(raw) > ROOM_DECISIONS_MAX:
        raise PayloadError(f"'room_decisions' must be a list of at most {ROOM_DECISIONS_MAX} decisions")
    out = []
    try:
        for d in raw:
            if not isinstance(d, dict):
                raise TypeError
            days, start, end, mini = d["days"], d["start"], d["end"], d["mini"]
            if (not isinstance(days, str) or not days or set(days) - set(DAYS) or mini not in MINIS
                    or any(isinstance(x, bool) or not isinstance(x, int) for x in (start, end)) or not 0 <= start < end <= 1440):
                raise ValueError
            rooms = [_str(d[k], ROOM_NAME_MAX).strip() for k in ("from_room", "to_room")]
            if not all(normalize_room(r) for r in rooms):
                raise ValueError
            unit = tuple(_str(x, 200) for x in _list(d.get("unit") or [], 50))
            out.append(Decision(_str(d["section"], 60), days, start, end, mini, rooms[0], rooms[1], unit))
    except PayloadError:
        raise
    except (KeyError, TypeError, ValueError):
        raise PayloadError("each room decision needs section, days, start, end, mini, from_room and to_room") from None
    return out


def _stamp(raw) -> dict:
    """The room check's inputs as the app names them (room-decisions.ts RoomStamp), echoed into the verdict it signs:
    the term, the dataset id, the head version, the key of the saved decisions and of the Rooms page's inputs. Strings
    of at most 200 characters, or null."""
    if raw is None:
        raw = {}
    if not isinstance(raw, dict):
        raise PayloadError("'stamp' must be an object")
    out = {}
    for k in ("term_id", "dataset_id", "head_version_id", "decisions_key", "rooms_key"):
        v = raw.get(k)
        if v is not None and (not isinstance(v, str) or len(v) > 200):
            raise PayloadError(f"'stamp.{k}' must be a string of at most 200 characters, or null")
        out[k] = v
    return out


def _digest_text(value) -> str:
    """Canonical JSON as the app's hash.ts canonicalJson writes it (keys sorted by UTF-16 code unit, no whitespace,
    JSON.stringify's numbers), so the decision write can work the same digest out again from Firestore. A whole float
    reads as JavaScript prints it ("6", never "6.0"); anything the two would print apart (a lone surrogate, a number
    past 2^53) only makes the digests differ, and the write refuses: never a wrong match."""
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if value != value or value in (float("inf"), float("-inf")):
            return "null"
        if value.is_integer() and abs(value) < 2 ** 53:
            return str(int(value))
        text = repr(value)
        if "e" in text:  # 1e-07 -> 1e-7, 1e+21 -> 1e+21 (JavaScript's exponent)
            mant, exp = text.split("e")
            text = f"{mant}e{'-' if exp.startswith('-') else '+'}{exp.lstrip('+-').lstrip('0') or '0'}"
        return text
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, (list, tuple)):
        return "[" + ",".join(_digest_text(x) for x in value) + "]"
    if isinstance(value, dict):
        items = sorted(((str(k), v) for k, v in value.items()), key=lambda kv: kv[0].encode("utf-16-be", "surrogatepass"))
        return "{" + ",".join(f"{json.dumps(k, ensure_ascii=False)}:{_digest_text(v)}" for k, v in items) + "}"
    return "null"


def room_check_digest(term_id, dataset, programs: list[str], locks: str, assignments, unplaced, room_decisions) -> str:
    """EGM review (2026-11-11): the digest of everything a room check ran on, as the request carried it (the build's
    dataset, the starting rows and their locks, the decisions sent), with the term, the lock choice and the scope as the
    op read them. The verdict carries it, so the decision write can work it out again from Firestore with the same pure
    functions the page used (room-decisions-store.ts roomCheckInputNow) and refuse a check run on anything else: the
    signature alone proves only that the engine ran on what the browser sent. sha256 hex. TS twin: roomCheckDigest."""
    body = {"term_id": term_id, "dataset": dataset, "programs": list(programs), "locks": locks,
            "assignments": assignments or [], "unplaced": unplaced or [], "room_decisions": room_decisions or []}
    return hashlib.sha256(_digest_text(body).encode("utf-8", "surrogatepass")).hexdigest()


def op_room_check(body: dict) -> dict:
    """PR 4b-1: the rooms as the next build will find them, before it runs (engine.room_check): the same dataset (the
    page's own transforms, build-choices.ts datasetForBuild), the same locks (`locks`, `assignments`) and scope
    (`programs`), and the term's saved decisions (`room_decisions`). Answers each decision's status, the recommendations
    (each with the moves it depends on and the other rooms that fit), the rooms no room fits, the units no
    recommendation can size, and a verdict stamped with its inputs (`stamp`) and the digest of what it ran on
    (room_check_digest), which the decision write compares inside its transaction. This module stays pure: api/engine.py
    signs the verdict (the chain module's sign_room_verdict) before it goes out. Nothing is stored and nothing changes."""
    ds = dataset_from_json(body.get("dataset"))
    programs = _programs(body.get("programs"), ds)
    locks = body.get("locks", "keep")
    if locks not in ("keep", "ignore"):
        raise PayloadError("'locks' must be \"keep\" or \"ignore\"")
    base, _dropped = schedule_from_json(body.get("assignments"), body.get("unplaced"), ds, drop_unknown=True)
    if locks == "ignore":
        base.locked = {(a, c) for a, c in base.locked if programs and ds.students[a].program not in programs}
    decisions = decisions_from_json(body.get("room_decisions"))
    stamp = _stamp(body.get("stamp"))
    check = room_check(ds, base if base.assignments else None, set(programs) or None, decisions)
    recs = check.plan.recommendations
    digest = room_check_digest(stamp["term_id"], body.get("dataset"), programs, locks, body.get("assignments"),
                               body.get("unplaced"), body.get("room_decisions"))
    verdict = {
        "v": 1, **stamp, "locks": locks, "programs": programs, "input_digest": digest,
        # what a decision write may save from this check: each recommendation's decisions, the rooms it may go to (the
        # pick, then the alternatives), the ids it depends on
        "recommendations": [{"id": r.id, "ids": r.ids, "rooms": [r.to_room] + [room for room, _n in r.alternatives],
                             "depends_on": list(r.depends_on), "decisions": [d.as_dict() for d in r.decisions()]}
                            for r in recs],
    }
    return {"decisions": [d.as_dict() for d in check.statuses], "recommendations": [r.as_dict() for r in recs],
            "unfit_rooms": [f.as_dict() for f in check.plan.flags], "problems": [x.as_dict() for x in check.plan.problems],
            "verdict": verdict}


def op_schedule(body: dict) -> dict:
    start = time.perf_counter()
    ds = dataset_from_json(body.get("dataset"))
    # 2026-11-20 (external review): on a build an absent place_tba means exclude (no answer = do not place new students
    # in classes with no set time); the browser always sends an explicit boolean, so this only arises from an old or
    # non-UI client. Display and interaction ops (_state) keep the neutral include default.
    settings = settings_from_json(body.get("settings"), place_tba_default=False)
    programs = _programs(body.get("programs"), ds)
    locks = body.get("locks", "keep")
    if locks not in ("keep", "ignore"):
        raise PayloadError("'locks' must be \"keep\" or \"ignore\"")
    base, dropped = schedule_from_json(body.get("assignments"), body.get("unplaced"), ds, drop_unknown=True)
    warnings = []
    if dropped:
        warnings.append(f"{len(dropped)} assignment(s) from the previous version were dropped because the student "
                        f"or section is not in this dataset: {some(dropped, 5)}")
    if locks == "ignore":  # in-scope locks are released; out-of-scope students keep theirs (they are kept as-is)
        base.locked = {(a, c) for a, c in base.locked if programs and ds.students[a].program not in programs}
    # PR 4b-1: Erin's saved room decisions (Term.roomDecisions), the only room changes a build makes
    decisions = decisions_from_json(body.get("room_decisions"))
    # 2026-11-20 (the owner): the locked rows a room past its seats keeps, the Master sheet's own placements (the
    # dataset's stored seed, `master_seed`) and rows saved with the room confirmed (the version's roomConfirmedAt
    # marker, `room_confirmed`), worked out on the base once the lock choice is applied (room_keep.protected_pairs; the
    # server's build gate reads the same rule from stored data). Both missing: nothing is protected
    try:
        master_seed = parse_rows(body.get("master_seed"), "master_seed")
        room_confirmed = parse_rows(body.get("room_confirmed"), "room_confirmed")
    except ValueError as exc:
        raise PayloadError(str(exc)) from None
    protected = protected_pairs(base, master_seed, room_confirmed)
    timings: dict = {}
    # round 10 (L1): the engine has ENGINE_BUDGET_S from the start of this op (parsing included), then answers the best
    # valid schedule so far; the independent check, the reports and the answer fit in the rest of the platform's 60 s
    sch = run(ds, settings, base=base if base.assignments else None, programs=set(programs) or None, timings=timings,
              deadline=start + ENGINE_BUDGET_S, decisions=decisions, keep_past_room=protected)
    if sch.stopped_early:
        warnings.append(STOPPED_WARNING)
    # PR 4b-1 (the owner's rules, room_moves.py): the decisions that applied (everything below reads the rooms as they
    # moved them), the ones that no longer do, the recommendations nobody has accepted, the fire limit's students and
    # the rooms the kept rows leave past their seats, each said in plain words
    uploaded = ds
    ds = sch.moved_dataset or ds
    warnings.extend(room_lines(sch))
    # 2026-11-05: a dataset converted before exemptions were kept to their own course still reads, but its freed
    # units count every alternative of the group; the run says so until the files are converted again
    legacy = legacy_exemptions_note(ds)
    if legacy:
        warnings.append(legacy)
    # round 5 (review, 2026-11-22): a dataset saved before the convert read a program's repeated cell once still holds
    # a group for each listing; the build reads it once, as listed first (Dataset.groups_for), and says so, naming a
    # pick or a saved exempt answer of the listing left out that differs (models.repeated_groups_notes)
    warnings.extend(repeated_groups_notes(ds))
    # the locked rows the run kept as they were, at the same section: a count for the page (keeping locks is the normal
    # outcome, not a warning). A row the fire limit transferred is still locked, in another section, and is listed apart
    # (fire_limit), not counted as kept
    kept_locked = sum(1 for pair in base.locked if pair in sch.locked and sch.assignments.get(pair) == base.assignments.get(pair))
    # 2026-11-05 (the Builder's decision 1): a locked row the engine left to the placement because it met another locked
    # row of the same student at once Monday to Thursday (engine.run records them as Schedule.released_locks; PR #131
    # review: read, never inferred from the locks that came back). Round 8: the Build pages send their rows still locked,
    # so this names the rows they released by the same rule too; they show their own lines for it in place of this one
    # (build-schedule-seed.ts markReleasedUnplaced)
    released = sorted(f"{a}: {base.assignments[(a, c)]}" for (a, c) in sch.released_locks)
    if released:
        warnings.append(f"{len(released)} locked placement(s) met another locked placement of the same student at once "
                        f"Monday to Thursday and were left to the scheduler instead of kept: {some(released, 5)}")
    # 2026-11-05 (the Builder's live Set B QA, 1 -> 69 unplaced after the max became a ceiling): a request with no seat
    # whose course's every section is at or past its max with the base's LOCKED rows (the Master sheet's own placements
    # on a first build, the kept locks on a rebuild) and prior enrollment alone. The scheduler never made that fullness
    # and never seats past a room; the line says so and what unlocks those students.
    raised = room_raised_note(ds, sch)
    if raised:
        warnings.append(raised)
    zkept = z_kept_note(ds, sch)  # 2026-11-20: the rows kept in a Z section, named once
    if zkept:
        warnings.append(zkept)
    note = locked_full_note(ds, sch, base, settings.place_tba)
    if note:
        warnings.append(note)
    # PR 3 (2026-11-10, Parth's decision 1): evenness ranks above "avoid if" notes and Friday overlaps, so a balancing
    # move may go against one; every such student is named. Then one line for the courses still above the band, each
    # with its reason in the section report's note (balance.uneven_reasons, the same code the report reads)
    flagged = balance_flags_note(sch)
    if flagged:
        warnings.append(flagged)
    uneven = uneven_summary(uneven_reasons(ds, sch, None, None, target_occupancy(ds, sch), sch.kept_outside,
                                           place_tba=settings.place_tba))
    if uneven:
        warnings.append(uneven)
    tba = tba_note(sch, settings)
    if tba:
        warnings.append(tba)
    t = time.perf_counter()
    if hard_conflicts(ds, sch):  # independent of the optimizer; should never fire
        warnings.append("The independent check found time conflicts in this result; do not export it.")
    # 2026-11-20: the same for rooms. The kept rows may leave a room past its seats; the build itself never adds a
    # student to a room at or past them. Read from the base and the result, never from the engine's own bookkeeping
    if rooms_the_build_grew(ds, sch, base, set(programs), protected):
        warnings.append(ROOM_CHECK_WARNING)
    # 2026-11-20: the same for the sections the build may not fill (a Z section; the TBA answer "no")
    if rows_the_build_may_not_add(ds, sch, base, set(programs), settings.place_tba):
        warnings.append(UNFILLABLE_CHECK_WARNING)
    timings["verify"] = _ms(t)
    t = time.perf_counter()
    reports = _reports(ds, sch, settings)
    timings["reports"] = _ms(t)
    assignments, unplaced = schedule_to_json(sch)
    return {**reports, "assignments": assignments, "unplaced": unplaced, "timings": timings,
            "timing_ms": _ms(start), "practice": not ds.exemptions, "warnings": warnings,
            "kept_locked": kept_locked, "stopped_early": sch.stopped_early, "settings": settings.to_dict(),
            # PR 4b-1: the rooms as data. The decided sections whole, so the app stores the run on a dataset with the
            # rooms Erin chose (build-choices.ts datasetWithRoomMoves): the dashboard figure, the save gate and the
            # exports read it. The recommendations, never applied (said in the warnings; the Build page reads them from
            # op_room_check before a build). `fire_limit`: the unprotected locked rows the build moved out of a room past
            # its seats or left for a person (engine.py step 7, narrowed 2026-11-20); `fire_outside`: the rooms left past
            # their seats by students outside the build's programs; `room_flags` lists every room still past its seats
            "room_decisions": [d.as_dict() for d in sch.room_decisions],
            "room_recommendations": [r.as_dict() for r in sch.room_recommendations],
            "room_problems": [x.as_dict() for x in sch.room_problems],
            "unfit_rooms": [f.as_dict() for f in sch.unfit_rooms],
            "fire_limit": [f.as_dict() for f in sch.fire_limit],
            "fire_outside": [o.as_dict() for o in sch.fire_outside],
            "room_flags": [f.as_dict() for f in sch.room_flags],
            "moved_sections": [section_to_json(s) for s in moved_sections(uploaded, ds)]}


# room lines a run's warnings carry one by one; past this, one line counts the rest (the data has them all)
ROOM_LINES = 8
# students a fire-limit line names one by one per room (the rest counted; the run's fireLimit and the needs-attention
# rows have them all)
FIRE_NAMES = 20
# 2026-11-20: what the build's own room check says when it fails (op_schedule). It never should
ROOM_CHECK_WARNING = "The independent check found a room this build filled past its seats; do not export it."


def rooms_the_build_grew(ds: Dataset, sch: Schedule, base: Schedule, programs: set[str],
                         protected: frozenset[tuple[str, str]] = frozenset()) -> list[str]:
    """The build's independent room check (2026-11-20): the room moments the result fills past their seats with more
    students than the rows a room past its seats may keep already put there. Those rows are read from the base and the
    result alone: a row of a student outside the build's programs the result has at the base's section, or a protected
    row (`protected`: room_keep.protected_pairs, the Master sheet's own placements and rows saved with the room
    confirmed) the result has at the base's section and did not release for a clash. Plus prior enrollment. Any other
    locked row is not counted, so a build that kept one in a room past its seats is flagged (the fire limit moves it,
    engine.py step 7). Empty for every engine build. Each entry: "HBH 1002: 5 students in 3 seats (4 kept)". TS twin:
    the baseline in store.ts createRun."""
    kept = {k: s.enrolled for k, s in ds.sections.items()}
    final = dict(kept)
    for pair, key in sch.assignments.items():
        final[key] += 1
        outside = bool(programs) and pair[0] in ds.students and ds.students[pair[0]].program not in programs
        if base.assignments.get(pair) == key and (outside or (pair in protected and pair not in sch.released_locks)):
            kept[key] += 1
    grew = {}
    for room, seats, _d, _half, members, _start, _end in over_moments(ds, final):
        now, was = sum(final[k] for k, _ in members), sum(kept[k] for k, _ in members)
        if now > max(seats, was):
            grew.setdefault(room, f"{room}: {now} students in {seats} seats ({was} kept)")
    return sorted(grew.values())


# 2026-11-20: what the build's own check says when the result has a new row in a section the build may not fill
# (models.build_may_fill: a Z section, or a class with no set time when the term answered "no"). It never should. TS
# twin: section-kind.ts rowsBuildMayNotAdd, in createRun.
UNFILLABLE_CHECK_WARNING = ("The independent check found a student this build placed in a Z section or a class with no "
                            "set time it does not use; do not export it.")


def _kept_pair(ds: Dataset, sch: Schedule, base: Schedule, programs: set[str], pair: tuple[str, str], key: str) -> bool:
    """A row the build kept as it was: the base has it at the same section, and it was locked (and not released for a
    clash) or belongs to a student outside the build's programs (rooms_the_build_grew's rule)."""
    outside = bool(programs) and pair[0] in ds.students and ds.students[pair[0]].program not in programs
    return base.assignments.get(pair) == key and (outside or (pair in base.locked and pair not in sch.released_locks))


def rows_the_build_may_not_add(ds: Dataset, sch: Schedule, base: Schedule, programs: set[str],
                               place_tba: bool = True) -> list[str]:
    """The build's independent check (2026-11-20): the result's rows in a section the build may not fill
    (models.build_may_fill: a Z section; a class with no set time when `place_tba` is false) that are not kept rows
    (_kept_pair). Each entry: "test0001 in 93-861 A". Empty for every engine build. TS twin: section-kind.ts
    rowsBuildMayNotAdd."""
    out = []
    for pair, key in sorted(sch.assignments.items()):
        sec = ds.sections.get(key)
        if sec is None or build_may_fill(sec, place_tba) or _kept_pair(ds, sch, base, programs, pair, key):
            continue
        out.append(f"{pair[0]} in {key}")
    return out


def z_kept_note(ds: Dataset, sch: Schedule) -> str | None:
    """The run's line for the students in a Z section (2026-11-20, the build plan's section 7): the build never puts
    anyone there, so each one is a kept row (a person's locked save, the office's placement, a student outside the
    build). None when there is none."""
    rows = sorted((aid, key) for (aid, _c), key in sch.assignments.items() if key in ds.sections and ds.sections[key].z_section)
    if not rows:
        return None
    n = len({aid for aid, _k in rows})
    return (f"{n} student{' is in a Z section' if n == 1 else 's are in Z sections'}, kept as placed: "
            f"{some([f'{aid} ({key})' for aid, key in rows], 5)}. The scheduler does not place students in Z sections.")


def tba_note(sch: Schedule, settings: Settings) -> str | None:
    """The run's line when the term answered "no" to the TBA question (2026-11-20): which required classes were left
    out, "course (n students)"; None when the build placed students in classes with no set time."""
    if settings.place_tba:
        return None
    head = "This build does not place students in classes with no set time (TBA)."
    left: dict[str, int] = {}
    for u in sch.unplaced:
        course = tba_left_out_course(u)
        if course:
            left[course] = left.get(course, 0) + 1
    if not left:
        return f"{head} No required class was left out."
    parts = [f"{c} ({n} student{'s' if n != 1 else ''})" for c, n in sorted(left.items())]
    return f"{head} Left out: {some(parts, 6)}. Needs attention lists them, one line per class."


def balance_flags_note(sch: Schedule) -> str | None:
    """PR 3 (2026-11-10, Parth's decision 1): the students a balancing move put against an "avoid if" note or into a
    Friday overlap, named (engine.BalanceFlag), and how many students balancing moved ended with a worse week; None when
    balancing cost nobody anything. Both are read on the final schedule (engine._flag_balance_moves)."""
    flags = sch.balance_flags
    if not flags and not sch.balance_costly:
        return None
    costly = (f" {sch.balance_costly} student(s) in all moved to even out a course ended with a week a little worse (a "
              "longer day, classes stacked on one day, a note or a Friday overlap).") if sch.balance_costly else ""
    if not flags:
        return costly.strip()
    return (f"{len(flags)} student(s) were moved to even out a course against an 'avoid if' note or into a Friday "
            f"overlap (evenness comes first): {some([f.words() for f in flags], 8)}. The section report's note names "
            f"them too.{costly}")


def room_lines(sch: Schedule) -> list[str]:
    """PR 4b-1: the run's rooms as warning lines, in plain words: the decisions that no longer apply, the recommendations
    nobody has accepted (open ones, each said once), the units no recommendation can size, and one line for the rooms
    still past their seats (kept_over_note)."""
    lines = []
    lost = [d for d in sch.room_decisions if d.status not in (APPLIES, DONE)]
    if lost:
        lines.append(f"{len(lost)} room decision(s) were not applied: "
                     f"{some([f'{d.section} ({d.why})' for d in lost], 8)}. Decide again on the Build page.")
    recs = sch.room_recommendations
    if recs:
        lines.append(f"{len(recs)} room recommendation(s) not accepted, so the build kept those rooms as they are: "
                     + " ".join(r.words() for r in recs[:ROOM_LINES])
                     + (f" ({len(recs) - ROOM_LINES} more.)" if len(recs) > ROOM_LINES else ""))
    lines += [x.words() for x in sch.room_problems]
    fire = fire_limit_note(sch)
    if fire:
        lines.append(fire)
    kept = kept_over_note(sch)
    return lines + ([kept] if kept else [])


def fire_limit_note(sch: Schedule) -> str | None:
    """The fire limit's line (engine.py step 7; 2026-11-11, narrowed by the owner 2026-11-20): one sentence per room
    the build took unprotected locked rows out of, naming the sections, the students moved, locked, to another section
    of the course (a move into a Friday overlap or against an "avoid if" note says so) and the students left for a
    person, then one per room still past its seats because the rows past them are students outside the build's
    programs. None when there is neither. The names are a summary (FIRE_NAMES per list): the run keeps every one
    (Run.fireLimit)."""
    if not sch.fire_limit and not sch.fire_outside:
        return None
    rooms: dict[tuple, list] = {}
    for f in sch.fire_limit:
        rooms.setdefault((f.room, f.seats, f.days, f.start, f.end, f.mini), []).append(f)
    parts = []
    for (room, seats, days, start, end, mini), outs in rooms.items():
        left = [f for f in outs if f.to_key is None]
        moved = [f for f in outs if f.to_key is not None]
        sections = sorted({f.from_key for f in outs})
        bits = []
        if moved:
            def why(f) -> str:
                notes = (["into a Friday overlap"] if f.friday else []) + (["against an 'avoid if' note"] if f.avoid_if else [])
                return f" ({' and '.join(notes)})" if notes else ""
            names = [f"{f.andrew_id} {f.from_key} -> {f.to_key}{why(f)}" for f in moved]
            bits.append(f"{len(moved)} student(s) moved to another section of the course with space, kept locked there and "
                        f"flagged in Needs attention: {some(names, FIRE_NAMES)}")
        if left:
            names = [f"{f.andrew_id} ({f.from_key}{'; ' + f.instead + ' asked for instead' if f.instead else ''})" for f in left]
            bits.append(f"{len(left)} student(s) left for a person in Needs attention: {some(names, FIRE_NAMES)}")
        when = when_words(days, start, end, mini)
        parts.append(f"{room} is full on {when} ({seats} seats). Locked placements that are not the Master sheet's own, "
                     f"and were not saved with this room confirmed, put more students there, so the build moved them out; "
                     f"{FIRE_REASON}. Flagged: {', '.join(sections)}. " + ". ".join(bits) + ".")
    for o in sch.fire_outside:
        names = [f"{a} ({k})" for a, k in o.students]
        parts.append(f"{o.room} is still past its {o.seats} seats on {when_words(o.days, o.start, o.end, o.mini)}: the rows "
                     f"past them are students outside this build's programs, which it never moves ({some(names, FIRE_NAMES)}). "
                     "Build their programs too, or move them by hand.")
    tail = " To keep a student in a full room, place them by hand and confirm the room." if sch.fire_limit else ""
    return "Fire limit: " + " ".join(parts) + tail


def _room_when(f) -> str:
    """"F 11:00AM-12:20PM (Mini 1)": when a room flag is past its seats."""
    return f"{f.days} {fmt_time(f.start)}-{fmt_time(f.end)}" + (f" (Mini {f.mini})" if f.mini in ("1", "2") else "")


def kept_over_note(sch: Schedule) -> str | None:
    """2026-11-20 (the owner's decision; build plan 8.2: show the amount, never silently remove the office's placements):
    one line for the rooms the result leaves past their seats (Schedule.room_flags), each with its time, students,
    seats, how far over and its sections. Only the rows the build kept and prior enrollment can put a room there (the
    build adds nobody to a room at or past its seats), and they stay where they are. None when no room is past its
    seats. The first ROOM_LINES rooms are named; the data has them all (room_flags)."""
    flags = sch.room_flags
    if not flags:
        return None
    # counted as the Dashboard counts rooms over their seats (over-max.ts roomEvents: one per room and its classes),
    # so the same classes over-full at two times are one room, each time still listed
    count = len({(f.room, tuple(k for k, _ in f.members)) for f in flags})
    one = count == 1
    rooms = "; ".join(f"{f.room}, {_room_when(f)}: {f.students} students in {f.seats} seats, "
                      f"{f.students - f.seats} over ({', '.join(f'{k} {n}' for k, n in f.members)})" for f in flags[:ROOM_LINES])
    more = f"; and {len(flags) - ROOM_LINES} more" if len(flags) > ROOM_LINES else ""
    return (f"{count} room{' holds' if one else 's hold'} more students than {'it has' if one else 'they have'} seats. "
            f"They are the Master sheet's own placements, rows a person saved with the room confirmed, students outside "
            f"this build's programs or students enrolled before, so "
            f"the build left them where they are and added nobody to {'this room' if one else 'these rooms'}: {rooms}{more}. "
            f"{'It shows' if one else 'They show'} as OVER ROOM. Mark final will ask about {'it' if one else 'them'}. "
            f"To fix {'it' if one else 'them'}, move a class to a larger room or move students to another section.")


def room_raised_note(ds: Dataset, sch: Schedule) -> str | None:
    """The Builder's room-seat rule (2026-11-06): the sections the run filled past their max up to their room's seats
    (less the seats kept for the room's other classes), with what the scheduler added past the max. Each entry names
    the max, the load, the ceiling and the physical room (PR #131 review, Bugbot: the ceiling is not the room's seats
    when other classes keep some). None when no section went past its max this way."""
    counts = sch.section_counts()
    occ = Occupancy(ds)
    # the office's load as the run saw it (locked rows + prior enrollment), so the room named is the one that bound
    # (PR #131 review, Bugbot: an empty load kept only each partner's max, not what it already holds past it)
    office_load = {k: s.enrolled for k, s in ds.sections.items()}
    for pair, key in sch.assignments.items():
        if pair in sch.locked:
            office_load[key] += 1
    took = []
    for key, (ceiling, office) in sorted(sch.room_ceilings.items()):
        s = ds.sections[key]
        load = s.enrolled + counts.get(key, 0)
        if load <= s.capacity or load <= office:
            continue
        occ.room_ceiling_for(ds, key, office_load)
        room, seats = occ.ceiling_room.get(key, (s.room or "its room", ceiling))
        where = f"{load} / {seats} seats in {room}" if ceiling >= seats else f"{load} / {ceiling} of the {seats} seats in {room} this class may use"
        took.append(f"{key} (max {s.capacity}): {where}")
    if not took:
        return None
    return (f"{len(took)} section(s) whose max was full took students up to the room's seats, never past the room or past the "
            f"seats its other classes may need (the max stays the planning target; these rows count as over the max): "
            f"{some(took, 8)}.")


def locked_full_note(ds: Dataset, sch: Schedule, base: Schedule, place_tba: bool = True) -> str | None:
    """The "no seat" rows (engine.FULL_REASON) whose course is full in every section and whose seats are mostly not the
    scheduler's: across the course's sections, the rows LOCKED in them (the base's locks the run kept: the Master
    sheet's own placements on a first build) plus prior enrollment are at least the rows the scheduler placed. One line
    naming those courses, each section's "locked + placed / max" with what bound it, the count of requests, and the
    ways out. With the room-seat rule a full section takes students up to its room, so a row left here means the room
    is full too (shared occupancy included), or a meeting's room seats are not known, or the room holds no more than
    the max, or the room's other classes keep its seats: each section says which (occupancy.room_ceiling_for, the
    reader the run used; PR #131 review, Bugbot: the room named is the one that bound, not always the section's own).
    None when no such row or when the base brought no locks. (Before 2026-11-10 also None with "Allow seats over the
    max" on, which seated these rows past the room; the switch is gone.) `place_tba` (2026-11-20): the run's TBA answer;
    the sections the build did not fill are left out, as the build left them out."""

    def sections_of(course: str) -> list[Section]:
        return [s for s in ds.sections_for(course) if build_may_fill(s, place_tba)]

    if not base.locked:
        return None
    locked_load: dict[str, int] = {}
    placed_load: dict[str, int] = {}
    for pair, key in sch.assignments.items():
        bucket = locked_load if pair in sch.locked else placed_load
        bucket[key] = bucket.get(key, 0) + 1
    courses: dict[str, int] = {}
    for u in sch.unplaced:
        if not u.reason.startswith(FULL_REASON) or FIRE_REASON in u.reason:  # a fire-limit row says its own
            continue
        secs = sections_of(u.course)
        full = secs and all(s.capacity and locked_load.get(s.key, 0) + placed_load.get(s.key, 0) + s.enrolled >= s.capacity for s in secs)
        office = sum(locked_load.get(s.key, 0) + s.enrolled for s in secs)
        if full and office >= sum(placed_load.get(s.key, 0) for s in secs):
            courses[u.course] = courses.get(u.course, 0) + 1
    if not courses:
        return None
    n = sum(courses.values())
    office_load = {k: locked_load.get(k, 0) + s.enrolled for k, s in ds.sections.items()}
    occ = Occupancy(ds)
    detail = []
    for course in sorted(courses):
        parts = []
        for s in sections_of(course):
            ceiling, why = occ.room_ceiling_for(ds, s.key, office_load)
            room, seats = occ.ceiling_room.get(s.key, (s.room or "its room", 0))
            if why == "raised":
                usable = f"{seats} seats" if ceiling is None or ceiling >= seats else f"{ceiling} of its {seats} seats this class may use"
                bound = f"room full ({room}, {usable})"
            elif why == "no_room":
                bound = "a meeting's room seats are unknown, so the max holds"
            elif why == "no_bigger":
                bound = f"the room holds no more than the max ({room} has {seats} seats)"
            elif why == "partners":
                bound = f"the room's other classes may still need its seats up to their maxes ({room}, {seats} seats)"
            else:
                bound = "no max on file"
            parts.append(f"{s.section} {office_load[s.key]} locked + {placed_load.get(s.key, 0)} / {s.capacity}: {bound}")
        detail.append(f"{course} ({courses[course]}: " + "; ".join(parts) + ")")
    return (f"{n} request(s) have no seat because every section of {some(sorted(courses), 6)} is full, and most of those "
            f"seats are placements already locked (the Master sheet's own) and prior enrollment, not the scheduler's: "
            f"{' | '.join(detail)}. A full section takes students up to its room's seats. These rooms have none left, "
            f"and the build never adds a student to a room at or past its seats. Raise the max (up to the room) or add a "
            f"section in the files, move the class to a larger room on the Rooms page, or unlock some of the office's "
            f"placements in Students and build again.")


def _keep_outside(body: dict, ds: Dataset, sch: Schedule) -> None:
    """PR 3 review (finding 5): the rows a scoped rebuild kept as they were, read back for a stored run from the run's
    programs (`programs`; [] or none = all, so none): every unlocked row of a student outside them, which the engine
    kept and never moved (engine.run's kept_outside). So a reopened run's section report counts the same fixed rows,
    and gives an uneven course the same reason, as the fresh run did (balance.fixed_loads)."""
    programs = set(_programs(body.get("programs"), ds))
    if programs:
        sch.kept_outside = {(a, c) for (a, c) in sch.assignments
                            if (a, c) not in sch.locked and a in ds.students and ds.students[a].program not in programs}


def op_report(body: dict) -> dict:
    ds, sch, settings = _state(body)
    _keep_outside(body, ds, sch)
    return {**_reports(ds, sch, settings), "practice": not ds.exemptions}


# ---------- moves ----------------------------------------------------------------------------------------

def _clock(minutes: int) -> str:
    return fmt_time(minutes).replace("AM", " AM").replace("PM", " PM")


def _day_span(sections: list[Section], sec: Section, max_span: int) -> tuple[str, bool]:
    """Longest day among `sec`'s meeting days once `sec` is in the timetable: 'Tue/Thu 9:30 AM–12:20 PM (8 h 50)'."""
    spans: dict[str, tuple[int, int]] = {}
    for mini in sec.minis():
        for day in {d for m in sec.meetings for d in m.days}:
            times = [(m.start, m.end) for s in sections if mini in s.minis() for m in s.meetings if day in m.days]
            lo, hi = min(t[0] for t in times), max(t[1] for t in times)
            if day not in spans or hi - lo > spans[day][1] - spans[day][0]:
                spans[day] = (lo, hi)
    if not spans:  # a TBA section (no meeting time yet) adds no day: nothing to span, never a long day
        return "No meeting time (TBA)", False
    lo, hi = max(spans.values(), key=lambda x: x[1] - x[0])
    days = "/".join(DAY_NAMES[d] for d in DAYS if spans.get(d) == (lo, hi))
    long = hi - lo > max_span
    return f"{days} {_clock(lo)}–{_clock(hi)}" + (f" ({(hi - lo) // 60} h {(hi - lo) % 60:02d})" if long else ""), long


def op_preview_move(body: dict) -> dict:
    ds, sch, settings = _state(body)
    aid, course = _student_course(body, ds)
    current = sch.assignments.get((aid, course))
    others = [ds.sections[k] for c, k in sch.student_sections(aid).items() if c != course]
    options = ds.sections_for(course)
    counts = sch.section_counts()
    load = {s.key: s.enrolled + counts.get(s.key, 0) for s in options}
    # issue #114: a section sharing its room and time is read against the pool when that is the tighter side
    occ = Occupancy(ds)
    load_all = section_loads(ds, sch)
    without_me = {k: v - (k == current) for k, v in load.items()}
    all_without_me = {k: v - (k == current) for k, v in load_all.items()}  # every section, the student lifted out
    # PR 3 (2026-11-10): each section measured against its share by typed max (balance.balance_weights), clamped at
    # what it can really fill (effective_seats: its max, or what its room's pool leaves it), the engine's own measure
    # (engine._fill / _balance_gap), so the preview's "Best fit" and targets agree with the build
    # 2026-11-20: the sections the build may fill (models.build_may_fill). A Z section, and with the run's TBA answer
    # "no" a section with no set time, is outside the split: never Best fit, no target, a plain note, and still a pick
    may_fill = [s for s in options if build_may_fill(s, settings.place_tba)]
    weights = balance_weights(may_fill, occ)
    seats = {k: effective_seats(occ, all_without_me, ds.sections[k]) for k in without_me}

    def fill(key: str, extra: int = 0) -> float:
        n = without_me[key] + extra
        f = n / weights[key]
        return max(f, 1.0) if ds.sections[key].capacity and seats[key] <= n else f

    def balance_gap(sec: Section) -> float:
        """Seats `sec` would be ahead of the emptiest sibling after the move, each against its own share (the
        engine's _balance_gap)."""
        low = min(fill(x.key) for x in may_fill)
        return (fill(sec.key, 1) - low) * weights[sec.key]

    # 2026-11-05 (the owner's direction): the real alternates for this student and course, each with how it differs
    # from the section they hold (alternates_for); a blocked section's note names the ones that fit instead, and the
    # panel offers them in place of any "Save anyway"
    alternates = alternates_for(ds, sch, aid, course, counts=counts, occ=occ)
    targets = proportional_targets(may_fill, load_all, target_occupancy(ds, sch)) if may_fill else {}
    candidates, costs = [], {}
    for sec in options:
        pv = preview_move(ds, sch, aid, course, sec.key, occ)
        after, limit = pv.to_load_after, pv.to_capacity or 0
        notes = [f"Time conflict with {k}" for k in pv.conflicts]
        if pv.conflicts:
            notes.append(fits_note(course, alternates))
        for o in others:
            if not sec.minis() & o.minis():
                continue
            for m in sec.meetings:
                for om in o.meetings:
                    if set(m.days) & set(om.days):
                        if 0 <= m.start - om.end <= BACK_TO_BACK_MINUTES:
                            notes.append(f"Back-to-back after {o.key}")
                        elif 0 <= om.start - m.end <= BACK_TO_BACK_MINUTES:
                            notes.append(f"Back-to-back before {o.key}")
        notes = list(dict.fromkeys(notes))
        span, long = _day_span(others + [sec], sec, settings.max_day_span_minutes)
        if long:
            notes.append("Long day")
        # 2026-11-09 (owner's rules): an exempt course is refused on the save, so the preview says so on the section
        # itself ("Exempt"). A room with no seat left says "Room full" with its numbers. 2026-11-20: a person may
        # still pick it and confirm the room (the op's `confirm_over_room`), so its verdict is "warn", not "blocked";
        # it is never rated, so it is never "Best fit" and nothing offers it by itself
        refusal = validator.check_placement(ds, sch, aid, sec.key, course=course, occ=occ,
                                            policy=validator.staff_policy(True)) if sec.key != current else None
        room_full = bool(refusal and validator.OVER_ROOM in refusal.codes)
        if room_full:
            r = next(r for r in refusal.reasons if r.code == validator.OVER_ROOM)
            notes.append(f"Room full ({r.detail.split(': ', 1)[-1]})")
        elif limit and after > limit:
            notes.append(f"Over capacity ({after} / {limit})")
        if refusal and validator.EXEMPT in refusal.codes:
            notes.append(f"Exempt from {course}")
        # 2026-11-20 (one of, never two): the student holds another course of the set; picking this one is a switch
        second = next((r for r in refusal.reasons if r.code == validator.SECOND_ALTERNATIVE), None) if refusal else None
        if second:
            held = validator.held_alternative(ds, aid, course, sch.student_sections(aid))
            if held:
                notes.append(f"Already takes {held[0]} ({held[1]}). Choosing this switches: {held[0]} is dropped.")
        unfilled = not build_may_fill(sec, settings.place_tba)
        if sec.z_section:
            notes.append(Z_PICK_NOTE)
        elif unfilled:
            notes.append(TBA_PICK_NOTE)
        if not pv.conflicts and not room_full and not unfilled and not second:
            costs[sec.key] = (_personal_cost(others + [sec], settings)
                              + settings.weight_balance * balance_gap(sec)
                              + (settings.weight_over_capacity * (after - limit) if limit and after > limit else 0))
        candidates.append({"section_key": sec.key, "times": sec.describe_times(),
                           "verdict": "blocked" if pv.conflicts else "warn" if notes else "ok",
                           "conflicts": pv.conflicts, "load_before": occ.binding(load_all, sec.key)[0], "load_after": after,
                           "capacity": limit or None, "shared_with": pv.to_shared_with, "day_span": span, "notes": notes,
                           "room_full": room_full,
                           "is_current": sec.key == current})
    best = min(costs, key=lambda k: (costs[k], k)) if costs else None
    for c in candidates:
        if c["section_key"] == best:
            c["notes"].append("Best fit")
    return {"andrew_id": aid, "course": course, "current": current,
            "current_times": ds.sections[current].describe_times() if current else None,
            "target": round(sum(load.values()) / len(load), 1),
            # round 8: each section's seats-proportional share (equal shares when a section has no max), as the engine
            # balances and the section report shows (second pass: by the seats a room pool leaves each section, the
            # report's rule); `target` (the plain mean) stays for older pages
            # 2026-11-09: past the maxes, up to what each room lets its section reach (metrics.target_occupancy)
            # PR 3 (2026-11-10): by typed max (balance.targets), and the course's gap from them now (balance.course_gap)
            "targets": {k: round(v, 1) for k, v in targets.items()},
            "gap": round(course_gap(load_all, targets, targets), 1),
            "best": best, "candidates": candidates, "alternates": alternates}


# 2026-11-20 (the TBA question): the move preview's note on a section with no set time when the run said "no"
TBA_PICK_NOTE = "No set time. This build did not place students here. You can still pick it."
# 2026-11-20 (the build plan's section 7): the move preview's note on a Z section. Never Best fit, no target, still a pick
Z_PICK_NOTE = "Z section. The scheduler does not place students here. You can still pick it."


def room_refusal(r: validator.Reason) -> str:
    """The move op's answer for a room with no seat left (validator OVER_ROOM) when the person has not confirmed the
    room: the room, its numbers and who is in it then. 2026-11-20: `confirm_over_room` is that confirmation, apart
    from the section max's."""
    numbers = r.detail.split(": ", 1)[1] if ": " in r.detail else r.detail
    others = f", with {', '.join(r.keys[1:])}" if len(r.keys) > 1 else ""
    return (f"{r.keys[0]} has no seat left in its room ({numbers}{others}). "
            "Confirm that you want to go past the room's seats.")


def op_apply_move(body: dict) -> dict:
    ds, sch, settings = _state(body)
    aid, course = _student_course(body, ds)
    # 2026-11-10 (PR 2; review item 2): no `force`. A Monday-to-Thursday clash is refused below from the validator's
    # verdict, like every other save; a `force` an old client sends is ignored, and the answer has no "forced" any more
    to, lock = body.get("to"), body.get("lock", False)
    also_drop = body.get("also_drop")
    confirm_over = body.get("confirm_over_capacity", False)
    confirm_room = body.get("confirm_over_room", False)
    if to is not None and not isinstance(to, str):
        raise PayloadError("'to' must be a section key or null")
    if not isinstance(lock, bool):
        raise PayloadError("'lock' must be true or false")
    if not isinstance(confirm_over, bool):
        raise PayloadError("'confirm_over_capacity' must be true or false")
    if not isinstance(confirm_room, bool):
        raise PayloadError("'confirm_over_room' must be true or false")
    if also_drop is not None and (not isinstance(also_drop, str) or also_drop == course):
        raise PayloadError("'also_drop' must be another course or null")
    if also_drop is not None and not ds.sections_for(also_drop):
        raise PayloadError(f"course {also_drop!r} has no sections in this dataset")
    before = dict(sch.assignments)
    also_from = None
    # The swap's drop comes first (PR #131 review, Codex): the new section is checked against the week the student
    # will have after the chosen course is dropped, so a course swapped for an overlapping alternative is clash-free
    # and saved in one step. A clash with any course the student keeps is still refused below. `sch` is this request's
    # own copy of the schedule (read from the body): a refusal below is a 400 and nothing is answered, so the drop
    # leaves no trace (tests/test_ops.py pins it).
    if also_drop:
        also_from = sch.assignments.get((aid, also_drop))
        apply_move(ds, sch, aid, also_drop, None, lock=False)
    if to is not None and to in ds.sections and ds.sections[to].course == course:
        # the rules are the validator's (a person's own move, staff_policy): their own lock is theirs to move; a seat
        # past the section max needs their confirmation (`confirm_over_capacity`); a seat past a ROOM's seats needs
        # its own (`confirm_over_room`, 2026-11-20: the section-max flag never covers a room); a Monday-to-Thursday
        # clash and a placement into a course the student is exempt from are never confirmed away (owner's rules,
        # 2026-11-09; the clash since 2026-11-10 here too: the op's `force` used to skip it). So the engine stops here
        # exactly what the save gate (store.ts createVersion) stops or asks about. The preview supplies the numbers.
        verdict = validator.check_placement(ds, sch, aid, to, course=course,
                                            policy=validator.staff_policy(confirm_over, confirm_room))
        if validator.EXEMPT in verdict.codes:
            raise PayloadError(validator.exempt_message(aid, course))
        if validator.SECOND_ALTERNATIVE in verdict.codes:  # 2026-11-20: a switch sends the held course as also_drop
            raise PayloadError(next(r.detail for r in verdict.reasons if r.code == validator.SECOND_ALTERNATIVE))
        if validator.CLASH_MON_THU in verdict.codes:
            clash_pv = preview_move(ds, sch, aid, course, to)
            raise PayloadError(f"{clash_pv.message()}. {alternates_line(course, alternates_for(ds, sch, aid, course))}")
        if validator.OVER_ROOM in verdict.codes:
            raise PayloadError(room_refusal(next(r for r in verdict.reasons if r.code == validator.OVER_ROOM)))
        if validator.OVER_MAX in verdict.codes:
            pv0 = preview_move(ds, sch, aid, course, to)
            shared = f", shared with {', '.join(pv0.to_shared_with)}{pv0.to_room}" if pv0.to_shared_with else ""
            raise PayloadError(f"{to} would be over its max ({pv0.to_load_after} / {pv0.to_capacity}{shared}). "
                               "Confirm that you want to go over the max.")
    try:
        pv = apply_move(ds, sch, aid, course, to, lock=lock)
    except ValueError as exc:  # "<to> conflicts with <keys>" or "not a section of <course>"
        raise PayloadError(str(exc)) from None
    if to is not None and not lock:
        sch.locked.discard((aid, course))
    # Round 4 (review, 2026-11-22): this student's rows only; every other student's rows go back as they came.
    # reconcile_requirements reads the student as Mark final does. Round 5: whatever the change (a move, an add, a
    # drop, a switch or a swap), what it leaves with no course is listed by that step alone, with a "requirement not
    # met" row (facts, and no search for its fix: webapi.UNMET_SAVED_FIX). The drop's "dropped by a manual change" row
    # and the imported schedule's rows (mark_missing_as_unplaced) were written here before it, each with a search for
    # its fix, and that search reads seats and clashes only: it offered a course that would be a second course of one
    # requirement ("90-706 A has no conflict; assign it in Review"), which Review then refused. Round 9: with the term's
    # TBA answer, so the engine's words for a request it rewrites read the sections as the build does
    reconcile_requirements(ds, sch, aid, settings.place_tba)
    _keep_outside(body, ds, sch)
    assignments, unplaced = schedule_to_json(sch)
    return {**_reports(ds, sch, settings), "assignments": assignments, "unplaced": unplaced,
            "from": pv.from_section, "to": to, "also_drop": also_drop, "also_from": also_from if also_drop else None,
            "diff_counts": _diff_counts(before, sch.assignments)}


# ---------- reimport -------------------------------------------------------------------------------------

def op_reimport(body: dict) -> dict:
    """Rows of an Assignments sheet (or a CSV) applied over the base schedule. A changed row is rejected, with its
    reason, when it clashes Monday to Thursday with the student's other rows, when it puts a room past its seats at
    some moment (2026-11-10, review item 12: the file's rows read together, as the save gate reads them), and when it newly
    places a student into a course they are exempt from (review item 6); the save gate (store.ts createRun) refuses
    the same rows, so the preview and the save agree. A row past a section's max but within its room is accepted with
    a warning.

    `keep_conflicts` (default false) is the one deliberate exception: a stored past year (Upload's "Store a schedule",
    a baseline run) is a record of what happened, so every row is kept, locked and its clashes reported as warnings;
    rooms and exemptions are not checked either, as the baseline save keeps them as they were."""
    ds, base, settings = _state(body)
    scope = _scope(body, ds, base)
    keep_conflicts = body.get("keep_conflicts", False)
    if not isinstance(keep_conflicts, bool):
        raise PayloadError("'keep_conflicts' must be true or false")
    bio = _decode_file("file", body.get("file"))
    try:
        rows = import_rows(bio, ds)
    except Exception as exc:
        ours = isinstance(exc, WorkbookTooLarge) or (
            isinstance(exc, ValueError) and str(exc).startswith(("missing column", "spreadsheet ")))
        reason = str(exc) if ours else \
            "could not read it (use the exported schedule.xlsx, which has an 'Assignments' sheet, or a CSV)"
        raise PayloadError(f"{bio.name}: {reason}") from None
    prop = base.copy()
    mine: dict[str, dict[str, str]] = {}
    for (a, c), k in prop.assignments.items():
        mine.setdefault(a, {})[c] = k
    accepted, rejected, warnings, unchanged = [], [], [], 0
    changes: dict[str, list[dict]] = {}  # andrew_id -> changed rows, file order
    for r in rows:  # pass 1: bad rows, unchanged rows and lock-only edits
        aid, course, key = r["andrew_id"], r["course"], r["section_key"]
        if r["problem"]:
            rejected.append({"row": r["row"], "andrew_id": aid, "course": course, "section_key": key,
                             "reason": r["problem"]})
            continue
        current = base.assignments.get((aid, course))
        if current == key:
            if r["locked"] is not None and r["locked"] != ((aid, course) in prop.locked):
                (prop.locked.add if r["locked"] else prop.locked.discard)((aid, course))
                accepted.append({"row": r["row"], "andrew_id": aid, "course": course, "from": current, "to": key})
            else:
                unchanged += 1
            continue
        changes.setdefault(aid, []).append(r)

    def clash(week: dict[str, str], r: dict) -> list[str]:
        sec = ds.sections[r["section_key"]]
        # the row's own course, not the section's: the proposed week is keyed by what the file typed
        return sorted(validator.clashing_keys(ds, sec, week, course=r["course"]))

    # With keep_conflicts (a stored past year) every row stays: each clash is reported once, on the later row in file
    # order, against the base rows the file leaves alone and the file's earlier rows for that student.
    if keep_conflicts:
        for aid, rs in changes.items():
            week = {c: k for c, k in mine.get(aid, {}).items() if c not in {r["course"] for r in rs}}
            for r in rs:  # file order
                against = clash(week, r)
                if against:
                    warnings.append({"row": r["row"], "message": f"{r['section_key']} conflicts with {', '.join(against)}"})
                week[r["course"]] = r["section_key"]

    # Otherwise the rows that can't be saved are refused, each with its reason, until what is left can be:
    #  * a course the student is exempt from (2026-11-10, review item 6): a row that newly places them in it (a move
    #    within a course they already hold places nobody new, as the save gate counts added pairs only);
    #  * a clash: each change is checked against the student's proposed week (base + all of that student's changed
    #    rows still in), so a swap works in any row order; clashing rows go last in file order first;
    #  * a room past its seats (review item 12): the rows left are applied all at once and every room moment with known
    #    seats is read before and after, as the save gate does (validator.ts roomPushes): a moment past its seats that
    #    the file grows gives up its latest rows in file order that add to it, until it is back at its seats (or at
    #    what the base already put there). So a swap between two full rooms adds nobody and passes, in either order.
    # Clash refusals are worked out again each round (a row left out keeps the student's old section, which may clash
    # with their other changed rows, and a row refused only for clashing with a row that is now out is not refused
    # any more). A room refusal is retried once, in file order, after the live set is stable: a later clash (or another
    # room refusal) may have freed a seat. Every round of the first loop refuses at least one more row for a room, so it
    # ends; the retry is one pass and keeps a row only when the rows that go through strictly grow.
    occ = Occupancy(ds)
    start = prop
    hard: dict[int, str] = {}  # row -> a refusal that stands (exempt, then room until retried)
    if not keep_conflicts:
        for aid, rs in changes.items():
            for r in rs:
                if (r["andrew_id"], r["course"]) not in start.assignments and validator.exempt(ds, r["andrew_id"], r["course"]):
                    hard[r["row"]] = validator.exempt_message(r["andrew_id"], r["course"])

    def alt_refusals(live_rows: list) -> dict[int, str]:
        """2026-11-20 (one of, never two): a row that goes through and newly places the student in a second course of
        an either-or set that applies to them, against the base rows and the file's earlier rows that go through, is
        refused with the switch sentence (the save gate, store.ts createRun, refuses the same rows). Read on the live
        rows only, so a row is never refused for a row that is itself refused (2026-11-20 review)."""
        out: dict[int, str] = {}
        held_by: dict[str, dict[str, str]] = {}
        for r in live_rows:  # file order
            aid = r["andrew_id"]
            held = held_by.setdefault(aid, dict(mine.get(aid, {})))
            other = validator.held_alternative(ds, aid, r["course"], held) \
                if r["course"] not in held and aid in ds.students else None
            if other:
                out[r["row"]] = validator.second_alternative_message(aid, r["course"], *other)
                continue
            held[r["course"]] = r["section_key"]
        return out

    before = validator.section_loads(ds, start)
    moments = [(members, room, seats) for k in ds.sections for members, _lim, room, seats, _name in occ.all_pools.get(k, ())
               if seats]
    moments = list({(m, room): (m, room, seats) for m, room, seats in moments}.values())

    def pass_live(sticky: dict[int, str]) -> tuple[dict[int, str], list]:
        refused = dict(sticky)
        fresh = not keep_conflicts
        while fresh:
            fresh = False
            for aid, rs in changes.items():
                theirs = [r for r in rs if r["row"] not in refused]
                week = {**mine.get(aid, {}), **{r["course"]: r["section_key"] for r in theirs}}
                bad = [r for r in theirs if clash(week, r)]
                if bad:
                    refused[bad[-1]["row"]] = f"conflicts with {', '.join(clash(week, bad[-1]))}"
                    fresh = True
            if not fresh:
                # the clashes are settled: a second course of one set is read on the rows that go through, worked out
                # again each call like the clashes (never sticky)
                alt = alt_refusals(sorted((r for rs in changes.values() for r in rs if r["row"] not in refused),
                                          key=lambda r: r["row"]))
                refused.update(alt)
                fresh = bool(alt)
        live_rows = sorted((r for rs in changes.values() for r in rs if r["row"] not in refused), key=lambda r: r["row"])
        return refused, live_rows

    def room_refusals(live_rows: list) -> dict[int, str]:
        after = dict(before)
        for r in live_rows:
            if old := start.assignments.get((r["andrew_id"], r["course"])):
                after[old] -= 1
            after[r["section_key"]] += 1
        grown = next(((m, room, seats) for m, room, seats in moments
                      if (n := sum(after[o] for o in m)) > seats and n > sum(before[o] for o in m)), None)
        if grown is None:
            return {}
        members, room, seats = grown
        keep = max(seats, sum(before[o] for o in members))
        excess = sum(after[o] for o in members) - keep
        adders = [r for r in live_rows if r["section_key"] in members
                  and start.assignments.get((r["andrew_id"], r["course"])) not in members]
        out: dict[int, str] = {}
        for r in adders[-excess:]:
            others = [o for o in members if o != r["section_key"]]
            out[r["row"]] = (f"{r['section_key']} has no seat left in its room ({keep} / {seats} seats in {room}"
                             f"{', with ' + ', '.join(others) if others else ''}). "
                             "Pick another section, or ask the office for a larger room.")
        return out

    while True:
        refused, live = pass_live(hard)
        if keep_conflicts:
            break
        extra = room_refusals(live)
        if not extra:
            break
        hard.update(extra)
    if not keep_conflicts:
        # one forward pass in file order (PR #154 review: restarting after every rescue was cubic and timed out past
        # ~1000 changed rows). A room refusal is dropped only when the rows that go through then strictly grow: the row
        # itself passes, no room is pushed past its seats, and no row that went through before is given up for it.
        room_mark = "has no seat left in its room"
        live_rows = {x["row"] for x in live}
        for r in sorted((x for rs in changes.values() for x in rs
                         if x["row"] in hard and room_mark in hard[x["row"]]), key=lambda x: x["row"]):
            trial = {k: v for k, v in hard.items() if k != r["row"]}
            _refused, trial_live = pass_live(trial)
            rows_now = {x["row"] for x in trial_live}
            if r["row"] in rows_now and live_rows < rows_now and not room_refusals(trial_live):
                hard, live_rows = trial, rows_now
        refused, live = pass_live(hard)
    prop = start.copy()
    counts = prop.section_counts()
    done: list[dict] = []
    over: list[dict] = []
    for r in live:
        aid, course, key = r["andrew_id"], r["course"], r["section_key"]
        current, sec = prop.assignments.get((aid, course)), ds.sections[key]
        if current:
            counts[current] -= 1
        counts[key] = counts.get(key, 0) + 1
        prop.assignments[(aid, course)] = key
        prop.locked.add((aid, course))
        load = sec.enrolled + counts[key]
        if sec.capacity and load > sec.capacity:
            over.append({"row": r["row"], "message": f"{key} is over capacity ({load} / {sec.capacity})"})
        done.append({"row": r["row"], "andrew_id": aid, "course": course, "from": current, "to": key})
    accepted += done
    warnings += over
    by_row = {r["row"]: r for rs in changes.values() for r in rs}
    rejected += [{"row": n, "andrew_id": by_row[n]["andrew_id"], "course": by_row[n]["course"],
                  "section_key": by_row[n]["section_key"], "reason": why} for n, why in refused.items()]
    accepted.sort(key=lambda x: x["row"])
    rejected.sort(key=lambda x: x["row"])
    prop.unplaced = [u for u in prop.unplaced if (u.andrew_id, u.course) not in prop.assignments]
    in_file = {r["andrew_id"] for r in rows}
    missing = ({a for a, _ in base.assignments} | {u.andrew_id for u in base.unplaced}) - in_file
    mark_missing_as_unplaced(ds, prop, scope)
    assignments, unplaced = schedule_to_json(prop)
    return {"filename": bio.name, "accepted": accepted, "rejected": rejected, "warnings": warnings,
            "unchanged": unchanged, "missing_from_file": len(missing), "proposed_assignments": assignments,
            "proposed_unplaced": unplaced, "problems": validate_schedule(ds, prop, scope),
            "summary": summarize(ds, prop, settings).as_dict()}


# ---------- export ---------------------------------------------------------------------------------------

RUN_DATA_MODES = ("synthetic", "anonymized", "real", "test")


def _run_meta(value) -> dict:
    """The run a file is stamped for. An unknown or missing data_mode reads as "real" (round 9, QA D4: no stamp and no
    file prefix, never a 400; the app's terms do the same); any other bad field is named in the error. `version`
    (round 10, F5) is optional: the version of the run the file is made from, stamped "Run #3 v5"; without it the stamp
    reads "Run #3" as before."""
    if not isinstance(value, dict):
        raise PayloadError("'run' must be {term, number, status, practice, data_mode}")
    if not isinstance(value.get("term"), str) or not value["term"].strip():
        raise PayloadError("'run.term' must be the term's name")
    if not isinstance(value.get("number"), int) or isinstance(value.get("number"), bool):
        raise PayloadError("'run.number' must be a whole number")
    if value.get("status") not in ("draft", "final", "test"):
        raise PayloadError("'run.status' must be one of draft, final, test")
    if not isinstance(value.get("practice"), bool):
        raise PayloadError("'run.practice' must be true or false")
    version = value.get("version")
    if version is not None and (not isinstance(version, int) or isinstance(version, bool) or version < 1):
        raise PayloadError("'run.version' must be a whole number from 1")
    mode = value.get("data_mode")
    return {**value, "data_mode": mode if isinstance(mode, str) and mode in RUN_DATA_MODES else "real"}


def _run_label(run_meta: dict) -> str:
    """"Run #3 v5" with the version (round 10, F5), "Run #3" without it. It goes in the cover and stamp lines only, never
    in a new column: the office's templates keep their columns (the meeting's template-integrity rule)."""
    version = run_meta.get("version")
    return f"Run #{run_meta['number']}" + (f" v{version}" if version else "")


def _stamps(run_meta: dict) -> list[str]:
    stamps = [] if run_meta["status"] == "final" else [f"DRAFT · {_run_label(run_meta)}"]
    if run_meta["practice"]:
        stamps.append("PRACTICE")
    stamps += {"synthetic": ["SYNTHETIC DEMO DATA"], "anonymized": [], "real": [], "test": ["TEST DATA"]}[run_meta["data_mode"]]
    return stamps


def _preflight(ds: Dataset, sch: Schedule, settings: Settings, run_meta: dict, scope: set[str]) -> dict:
    checks = []

    def check(cid, status, title, detail):
        checks.append({"id": cid, "status": status, "title": title, "detail": detail})

    conflicts = hard_conflicts(ds, sch)
    # the owner's rule (2026-11-05): a Friday overlap is allowed, and a TBA section has no time to clash with; both are
    # named on this line (not counted as conflicts) so nobody reads a quiet "no conflicts" as "nothing overlaps"
    fridays, tba = friday_overlaps(ds, sch), unresolved_times(ds, sch)
    notes = ([f"{len(fridays)} pair(s) overlap on a Friday, which is allowed"] if fridays else []) + (
        [f"{len(tba)} placement(s) are in a section with no time yet (TBA: {some(sorted({k for _, k in tba}))}), "
         "so they can't be checked"] if tba else [])
    check("conflicts", "bad" if conflicts else "ok", "Time conflicts",
          (f"{len(conflicts)} clash(es) Monday to Thursday: {some([f'{a}: {x} and {y}' for a, x, y in conflicts])}"
           if conflicts else "No student has two classes at the same time Monday to Thursday.")
          + "".join(f" {n[0].upper()}{n[1:]}." for n in notes))
    integrity = [p for p in validate_schedule(ds, sch, scope) if " conflicts with " not in p and "over capacity" not in p]
    check("integrity", "bad" if integrity else "ok", "Assignments match the dataset",
          some(integrity) if integrity else "Every assignment names a known student and a section of its course.")
    stu = student_report(ds, sch, settings)
    if "units_vs_target" not in stu.columns:  # the report drops the columns when no program has a unit target
        check("unit_target", "ok", "Unit targets", "No unit targets on file (the curriculum map carries none).")
    else:
        # round 9: one formula (metrics.units_vs_target, units + freed - target): an exemption's units count toward
        # the target, so a student with exemptions is checked too
        below = stu[(stu["units_vs_target"] < 0) & stu["andrew_id"].isin(scope)]["andrew_id"].tolist() if len(stu) else []
        check("unit_target", "warn" if below else "ok", "Unit targets",
              f"{len(below)} student(s) below their core unit target (exemptions count toward it): {some(below)}"
              if below else "Every student meets their core unit target (exemptions count toward it).")
    check("unplaced", "warn" if sch.unplaced else "ok", "Unplaced requests",
          f"{len(sch.unplaced)} request(s) still need a section." if sch.unplaced else "Every required course is placed.")
    # the figure's rule (Builder's decision 4, 2026-11-05; metrics.over_max_events, the browser's overMaxEvents): a
    # section past its own Maximum Enrollment counts once, a room past its seats counts once however many sections
    # meet there, so the count equals Summary.over_capacity_sections and the Dashboard's
    # The two kinds are two checks, both warnings. "Section max" (over_capacity) is one "I've seen this" clears.
    # "Room seats" (over_room) names each room and how far over. 2026-11-19 (build plan 8.2: the office can approve an
    # overage, and the amount is shown): it no longer blocks. Mark final asks about each room, and the server checks
    # them by key and records them (store.ts patchRun). So `ok` stays true with a room over. A run that is FINAL was
    # asked already, so it is not told it will be. (A stored past year is never asked: the Export page says so.) The dataset is the one
    # the page reads, each room's seats as the Rooms page has them now.
    secs, rooms = over_max_events(ds, sch)
    over = [f"{e.key} ({e.load} / {e.capacity})" for e in secs]
    check("over_capacity", "warn" if over else "ok", "Section max",
          f"{len(over)} section(s) past Maximum Enrollment: {some(over, 10)}"
          if over else "No section is past its Maximum Enrollment.")
    rooms_over = [f"{e.label} ({e.load} / {e.seats} seats, +{e.over_by})" for e in rooms]
    check("over_room", "warn" if rooms else "ok", "Room seats",
          f"{len(rooms)} room{' has' if len(rooms) == 1 else 's have'} more students than seats at the same moment: "
          f"{some(rooms_over, 10)}.{'' if run_meta['status'] == 'final' else ' Mark final asks you to accept each room.'}"
          if rooms else "No room holds more students than its seats.")
    check("practice", "warn" if run_meta["practice"] else "ok", "Practice run",
          "No exemptions file: files are stamped PRACTICE and this run can't be marked final."
          if run_meta["practice"] else "Exemptions are on file.")
    mode = run_meta["data_mode"]
    check("data_mode", "ok" if mode in ("real", "anonymized") else "warn", "Data mode",
          {"synthetic": "Demo data made by the app: files are marked DEMO.",
           "test": "Test term: every file is marked TEST DATA. Not the real class.",
           "anonymized": "Staff-only student records. Andrew IDs and names as uploaded.",
           "real": "Real student data. Andrew IDs and names as uploaded."}[mode])
    return {"ok": all(c["status"] != "bad" for c in checks), "checks": checks}


def _slug(text: str) -> str:
    return re.sub(r"[^A-Za-z0-9]+", "_", text).strip("_") or "export"


# Every file the engine hands back says what data it holds in its name: demo data from the app, a test term's copies.
# Real and anonymized data carry no prefix (the browser uses the same rule for the files it names itself).
DATA_MODE_PREFIX = {"synthetic": "DEMO_", "test": "TEST_", "anonymized": "", "real": ""}


def _export_file(name: str, ds: Dataset, sch: Schedule, settings: Settings, run_meta: dict, program,
                 before_file=None, section=None) -> dict:
    stamps = _stamps(run_meta)
    cover = [f"{run_meta['term']} · {_run_label(run_meta)} ({run_meta['status']})", *stamps] if stamps else None
    advisor = re.fullmatch(r"advisor_(.+)\.xlsx", name)
    if program is not None and (name != "cheat_sheet.xlsx" or not isinstance(program, str) or program not in ds.programs):
        raise PayloadError("'program' is only for cheat_sheet.xlsx and must be a program in the dataset")
    if advisor and advisor.group(1) not in ds.programs:
        raise PayloadError(f"unknown program {advisor.group(1)!r} for an advisor workbook")
    # round 9: one section's roster names its section; nothing else takes one
    if section is not None and name != "section_roster.xlsx":
        raise PayloadError("'section' is only for section_roster.xlsx")
    if name == "section_roster.xlsx" and (not isinstance(section, str) or section not in section_students(sch)
                                          or section not in ds.sections):
        raise PayloadError("'section' must be a section this schedule places students in, e.g. \"95-703 A\"")
    prefix = DATA_MODE_PREFIX[run_meta["data_mode"]]
    content_type = XLSX
    # what to build, decided (and the request checked) before anything is built
    if name == "s3_rosters.xlsx":
        build, stem = (lambda: s3_rosters_workbook(ds, sch, stamp=cover)), "s3_rosters"
    elif name == "schedule.xlsx":
        build, stem = (lambda: schedule_workbook(ds, sch, settings, stamp=cover)), "schedule"
    elif name == "assignments.xlsx":
        build, stem = (lambda: assignments_workbook(ds, sch, stamp=cover)), "assignments"
    elif name == "cheat_sheet.xlsx":
        build = lambda: cheat_sheet_workbook(ds, sch, program, stamp=cover)  # noqa: E731
        stem = f"cheat_sheet_{_slug(program)}" if program else "cheat_sheet"
    elif name == "conflict_sheets.xlsx":
        build, stem = (lambda: conflict_sheets_workbook(ds, stamp=cover)), "conflict_sheets"
    elif name == "section_capacity.xlsx":
        build, stem = (lambda: section_capacity_workbook(ds, sch, stamp=cover)), "section_capacity"
    elif advisor:
        build = lambda: program_workbook(ds, sch, advisor.group(1), settings, stamp=cover)  # noqa: E731
        stem = f"advisor_{_slug(advisor.group(1))}"
    elif name == "section_roster.xlsx":
        build = lambda: section_roster_workbook(ds, sch, section, stamp=cover)  # noqa: E731
        stem = roster_entry_name(section).rsplit(".", 1)[0]  # "95-703 A roster"
    elif name == "section_rosters.zip":
        build, stem = (lambda: section_rosters_zip(ds, sch, stamp=cover, prefix=prefix)), "section_rosters"
        content_type = "application/zip"
    else:
        raise PayloadError(f"unknown export file {name!r}")
    ext = name.rsplit(".", 1)[1]
    if ext not in ("xlsx", "zip"):
        raise PayloadError(f"unknown export file {name!r}")
    # The run number keeps two runs of the same day apart; FINAL is visible in the name itself.
    tag = f"run{run_meta['number']}" + ("_FINAL" if run_meta["status"] == "final" else "")
    out_name = f"{prefix}{stem}_{_slug(run_meta['term'])}_{tag}.{ext}"
    if before_file is not None:
        # the activity log's entry comes first (round 6 §9.36): if it can't be written, nothing is built or returned
        which = program if isinstance(program, str) else (advisor.group(1) if advisor else None)
        before_file({"type": "data.export",
                     "target": {"file": out_name, **({"program": which} if which else {})},
                     "details": {"op": "export", "file": name, "program": which, "term": run_meta["term"],
                                 "run": run_meta["number"], "status": run_meta["status"],
                                 # round 10 (F5): the version the file is stamped with, when the browser sent it
                                 **({"version": run_meta["version"]} if run_meta.get("version") else {}),
                                 **({"section": section} if section is not None else {})}})
    return {"name": out_name, "content_type": content_type, "data": base64.b64encode(build()).decode()}


def op_export(body: dict, before_file=None) -> dict:
    """The pre-flight checks, and with `file` that workbook. `before_file(event)` (api/engine.py: the chain entry) is
    called once the request is known to be good and before the workbook is built; the pre-flight alone calls nothing."""
    ds, sch, settings = _state(body)
    run_meta = _run_meta(body.get("run"))
    name, program, section = body.get("file"), body.get("program"), body.get("section")
    if name is not None and not isinstance(name, str):
        raise PayloadError("'file' must be an export file name")
    if name is None and section is not None:
        raise PayloadError("'section' is only for section_roster.xlsx")
    preflight = _preflight(ds, sch, settings, run_meta, _scope(body, ds, sch))
    file = _export_file(name, ds, sch, settings, run_meta, program, before_file, section) if name is not None else None
    return {"preflight": preflight, "file": file}


# ---------- diff -----------------------------------------------------------------------------------------

def op_diff(body: dict) -> dict:
    a, _ = schedule_from_json(body.get("a"), [])
    b, _ = schedule_from_json(body.get("b"), [])
    return {"changes": History.diff(a, b)}


SCHOOL_KEYS = ("conflict_sheets", "curriculum_map", "room_capacity", "master_sheet")
# the browser's choices.ts limits (MAX_CHOICE_ITEMS, MAX_CHOICE_OPTIONS): a choice list is never longer than one Convert
# can store, and a choice never has more alternatives than the panel shows
MAX_CHOICES_ON_FILE = 200
MAX_CHOICE_COURSES = 6


def choices_on_file_from(raw) -> list[tuple[str, tuple[str, ...], str]]:
    """2026-11-05 (the owner's upload lifecycle rule; Codex review of PR #131): the term's "course A or course B"
    choices kept from an earlier Curriculum map, as the browser sends them when that slot is empty
    (`choices_on_file: [{program, courses, label?}]`) → ``[(program, courses, label)]`` for load_school_bundle. A
    program is 1–40 characters, the courses 2–6 distinct course numbers (12 characters each), the label at most 200
    (``"A or B"`` when missing). None or [] → []. Anything else raises ValueError naming the shape."""
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise ValueError("'choices_on_file' must be a list of {program, courses, label}")
    if len(raw) > MAX_CHOICES_ON_FILE:
        raise ValueError(f"'choices_on_file' lists more than {MAX_CHOICES_ON_FILE} choices")
    out: list[tuple[str, tuple[str, ...], str]] = []
    for x in raw:
        try:
            program = _str(x["program"], 40).strip()
            courses = tuple(dict.fromkeys(_str(c, 12).strip() for c in _list(x["courses"], MAX_CHOICE_COURSES)))
            label = _str(x.get("label") or "", 200).strip()
        except (KeyError, TypeError, AttributeError, PayloadError):
            raise ValueError("'choices_on_file' must be a list of {program, courses, label}") from None
        if not program or len(courses) < 2 or not all(courses):
            raise ValueError("'choices_on_file': each choice names a program and two or more courses")
        out.append((program, courses, label or " or ".join(courses)))
    return out


def op_school_bundle(body: dict, before_file=None) -> dict:
    """Parse school Conflict Sheets / curriculum / rooms into uploadable CSVs without inventing OR cores.
    `before_file(event)` (api/engine.py: the chain entry) is called once every workbook has decoded and before any
    CSV is built."""
    from .school_bundle import load_school_bundle

    files = body.get("files") or {}
    if not isinstance(files, dict):
        raise PayloadError("'files' must be an object")
    unknown = sorted(set(files) - set(SCHOOL_KEYS))
    if unknown:
        raise PayloadError(f"unknown school file key(s): {', '.join(unknown)}")
    if not files:
        raise PayloadError("provide at least one of conflict_sheets, curriculum_map, room_capacity, master_sheet")
    # A Test term's copy of the Master sheet may have its Andrew IDs blanked: those rows get rowNNNN placeholders
    # (parse_master_students) instead of being errors. The browser sends it only for a Test term.
    placeholder_ids = body.get("placeholder_ids", False)
    if not isinstance(placeholder_ids, bool):
        raise PayloadError("'placeholder_ids' must be true or false")
    # Round 9: the room capacities edited in the app (the Rooms page) win over the room sheet's at convert
    try:
        overrides = room_overrides_from(body.get("room_overrides"))
        # 2026-11-05: the workspace's rooms on file, the room sheet when no Room capacity workbook is in the slot
        sheet = room_sheet_from(body.get("room_sheet"))
        # 2026-11-05: the term's "A or B" choices on file, this term's curriculum choices when no Curriculum map is in
        # the slot (the cores on file go to validate as fallback_programs; without these the build would require both)
        choices = choices_on_file_from(body.get("choices_on_file"))
    except ValueError as exc:
        raise PayloadError(str(exc)) from None
    decoded = {key: _decode_file(key, files[key]) for key in SCHOOL_KEYS if key in files}
    if before_file is not None:
        names = [bio.name[:200] for bio in decoded.values()]
        before_file({"type": "data.export",
                     "target": {"file": ", ".join(names)[:500]},
                     "details": {"op": "school_bundle", "program": None, "inputs": list(decoded), "files": names}})
    bundle = load_school_bundle(**{key: decoded.get(key) for key in SCHOOL_KEYS}, placeholder_ids=placeholder_ids,
                                room_overrides=overrides, room_sheet=sheet, choices_on_file=choices)
    return {
        "ok": bundle.report.ok,
        "summary": bundle.summary(),
        # round 9: the limit goes as `section_limit` (the room edits of this convert applied) next to the typed
        # `max_enrollment` and the files' `room_capacity`, so validate keeps this limit and a build can redo it
        # 2026-10-31: LF rows on every host; pandas ends rows with os.linesep by default, so Windows sent CRLF
        "sections_csv": "" if bundle.sections.empty else _sections_csv(bundle.sections),
        "programs_csv": "" if bundle.programs.empty else bundle.programs.to_csv(index=False, lineterminator="\n"),
        # #112: the Curriculum map's "Core units: N" lines as the program-settings table (empty when it has none)
        "program_settings_csv": "" if bundle.unit_targets.empty else bundle.unit_targets.to_csv(index=False, lineterminator="\n"),
        "rooms_csv": "" if bundle.rooms.empty else bundle.rooms.to_csv(index=False, lineterminator="\n"),
        # round 11: the room sheet's rows for Dataset.rooms (the Rooms page lists rooms no section uses); the columns
        # by name, and only rows the app's dataset check takes (a room name, 1..MAX_ENROLLMENT_MAX seats)
        "rooms": _room_rows(bundle.rooms),
        "students_csv": "" if bundle.students.empty else bundle.students.to_csv(index=False, lineterminator="\n"),
        "exemptions_csv": "" if bundle.exemptions.empty else bundle.exemptions.to_csv(index=False, lineterminator="\n"),
        "unresolved_choices": [c.__dict__ for c in bundle.unresolved_choices],
        "or_groups": [g.__dict__ for g in bundle.or_groups],
        "choice_items": bundle.choice_items,
        "placements": bundle.placements,
        "placement_groups": [{"id": g.id, "courses": list(g.courses), "programs": list(g.programs)} for g in bundle.placement_groups],
        "soft_constraints": [_soft_constraint_json(c) for c in bundle.soft_constraints],
        "notes": bundle.notes,
        "errors": list(bundle.report.errors),
        "warnings": list(bundle.report.warnings),
        "unknown_tracks": list(bundle.unknown_tracks),
        "guessed_tracks": list(bundle.guessed_tracks),
        "program_map": dict(bundle.program_map),
        "warning_groups": list(bundle.warning_groups),
        "students_by_program": dict(bundle.students_by_program),
        # The schedule the Master sheet's Students tab already holds (a past year's record): IDs and section keys only.
        # Rows with an unknown section stay in; the reimport op rejects them later ("unknown section"), never invents one.
        "schedule": {
            "rows": [list(r) for r in bundle.schedule_rows],
            "students": len({r[0] for r in bundle.schedule_rows}),
            "unknown_sections": list(bundle.schedule_unknown),
            "duplicates": bundle.schedule_duplicates,
        },
        **bundle.response_extras(),
    }


def op_room_sheet(body: dict) -> dict:
    """One Room capacity workbook read for Ask's "update the room numbers from this file" (2026-10-30): the sheet's
    rows as ``[{room, seats}]`` with the parser's errors and warnings, nothing written and no file handed back, so it
    is not in FILE_OPS (no download gate, no data.export entry). Any staff role can call it through /api/engine, which
    is fine for a read-only parse; saving the numbers is the rooms route's PATCH (admins with edit access). The same
    guards as a convert: _decode_file's 3 MB, name and magic checks, then _probe_workbook's workbook limits."""
    from .school_bundle import SchoolBundle, _probe_workbook, parse_room_capacity

    bio = _decode_file("room_capacity", body.get("file"))
    out = SchoolBundle()
    rows = parse_room_capacity(bio, out.report) if _probe_workbook(out, "room_capacity", bio) else pd.DataFrame()
    return {"rooms": _room_rows(rows, out.report.warnings), "errors": out.report.errors[:MAX_ISSUES],
            "warnings": out.report.warnings[:MAX_ISSUES]}


def _room_rows(rooms: pd.DataFrame, warnings: list | None = None) -> list[dict]:
    """The room sheet as ``[{room, seats}]`` for Dataset.rooms (round 11): the ``room`` and ``capacity`` columns by name
    (never by position), rows the app's dataset check would refuse left out (a blank or over-long name, seats outside
    1..MAX_ENROLLMENT_MAX) and at most DATASET_ROOMS_MAX of them, so one odd sheet row, or an over-long sheet, never
    refuses the whole upload. A room listed twice keeps the smaller seats (filesSeatsByRoom / roomSheetRooms)."""
    if rooms.empty:
        return []
    out = []
    index: dict[str, int] = {}
    listed: dict[str, set[int]] = {}
    for room, cap in rooms[["room", "capacity"]].itertuples(index=False):
        name = str(room).strip()
        if not name or len(name) > ROOM_NAME_MAX or pd.isna(cap):
            continue
        seats = int(cap)
        if seats != cap or not 1 <= seats <= MAX_ENROLLMENT_MAX:
            continue
        key = normalize_room(name)
        if not key:
            continue
        at = index.get(key)
        if at is not None:
            listed[key].add(seats)
            out[at] = {"room": out[at]["room"], "seats": min(out[at]["seats"], seats)}
            continue
        if len(out) == DATASET_ROOMS_MAX:
            break
        index[key] = len(out)
        listed[key] = {seats}
        out.append({"room": name, "seats": seats})
    if warnings is not None:
        warnings.extend(duplicate_room_warnings({k: (out[i]["room"], listed[k], out[i]["seats"]) for k, i in index.items()}))
    return out


def _sections_csv(sections: pd.DataFrame) -> str:
    """The convert's sections as CSV for the browser (round 9): ``capacity`` renamed ``section_limit`` once the typed
    ``max_enrollment`` is beside it (ingest.load_sections reads the max as the max and keeps this limit)."""
    if "max_enrollment" in sections.columns:
        sections = sections.rename(columns={"capacity": "section_limit"})
    return sections.to_csv(index=False, lineterminator="\n")


def op_check(body: dict) -> dict:
    """The check after a build (2026-11-20; scheduler/check.py): ``{mode: "facts", limits?}`` answers what the rules
    could not settle and the schedule's figures; ``{mode: "score", candidates: [{id, changes: [{andrew_id, course,
    to}]}]}`` keeps each candidate, in order, that makes no figure worse and one better. Writes nothing."""
    from . import check

    ds, sch, settings = _state(body)
    mode = body.get("mode")
    if mode == "facts":
        limits = body.get("limits")
        if limits is not None and not isinstance(limits, dict):
            raise PayloadError("'limits' must be an object")
        return {"figures": check.figures(ds, sch, settings), "facts": check.facts(ds, sch, settings, limits)}
    if mode == "score":
        candidates = body.get("candidates")
        if not isinstance(candidates, list):
            raise PayloadError("'candidates' must be a list")
        if len(candidates) > 50:
            raise PayloadError("list exceeds 50 entries")
        confirmed = body.get("confirmed_requirement_drops", [])
        if not isinstance(confirmed, list) or not all(isinstance(key, str) for key in confirmed):
            raise PayloadError("'confirmed_requirement_drops' must be a list of strings")
        return check.score(ds, sch, settings, candidates, frozenset(confirmed))
    if mode == "withdrawals":
        ids, rebalance = body.get("withdrawals"), body.get("rebalance", False)
        if not isinstance(ids, list) or not 1 <= len(ids) <= 200 or not all(
                isinstance(aid, str) and 1 <= len(aid) <= 128 and not any(c.isspace() for c in aid) for aid in ids):
            raise PayloadError("'withdrawals' must contain 1 to 200 student IDs")
        if not isinstance(rebalance, bool):
            raise PayloadError("'rebalance' must be true or false")
        return check.withdrawal_preview(ds, sch, settings, ids, _programs(body.get("programs"), ds), rebalance)
    raise PayloadError("'mode' must be \"facts\", \"score\" or \"withdrawals\"")


def op_ping(_body: dict) -> dict:
    """Cheap warm-up so a later validate/schedule/report does not pay a cold Python start."""
    return {"ok": True}


def op_school_synth(body: dict) -> dict:
    """Return fake Erin-format workbooks. IDs are test001…; names are Test Student 001. Never real people."""
    from .school_synth import workbooks_as_bytes

    n = body.get("students", 12)
    if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= 200:
        raise PayloadError("'students' must be a whole number from 1 to 200")
    files = workbooks_as_bytes(n_students=n)
    names = {
        "conflict_sheets": "Conflict Sheets.xlsx",
        "curriculum_map": "Curriculum map.xlsx",
        "room_capacity": "Room capacity.xlsx",
        "master_sheet": "Master sheet.xlsx",
    }
    return {
        "ok": True,
        "files": {
            key: {"name": names[key], "content_type": XLSX, "data": base64.b64encode(data).decode()}
            for key, data in files.items()
        },
        "note": "Fake demo files only: Andrew IDs are test001, test002, … and names are Test Student 001. Not real students.",
    }


OPS = {"ping": op_ping, "validate": op_validate, "schedule": op_schedule, "report": op_report,
       "preview_move": op_preview_move, "apply_move": op_apply_move, "reimport": op_reimport, "export": op_export,
       "diff": op_diff, "school_bundle": op_school_bundle, "school_synth": op_school_synth,
       "room_sheet": op_room_sheet, "room_check": op_room_check, "check": op_check}


FILE_OPS = ("export", "school_bundle")  # the ops that can hand back a file (cloud.download_refusal, the chain)


def dispatch(body, before_file=None) -> dict:
    """Run the op named in `body["op"]`; raises PayloadError (400) for bad input. `before_file(event)` reaches the
    file ops only (FILE_OPS): they call it right before building a file, so a hook that raises (the chain can't be
    written) means no file is built or returned. This module stays pure: the hook is the handler's."""
    if not isinstance(body, dict):
        raise PayloadError("body must be a JSON object")
    name = body.get("op") if isinstance(body.get("op"), str) else None
    op = OPS.get(name) if name else None
    if op is None:
        raise PayloadError(f"unknown or missing 'op'; use one of {', '.join(OPS)}")
    return op(body, before_file=before_file) if before_file is not None and name in FILE_OPS else op(body)
