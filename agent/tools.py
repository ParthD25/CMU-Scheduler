"""The agent's tools. Each one wraps a function the engine already has (scheduler/*), so every number the agent
quotes comes from the same code the office uses. The docstring of each tool is what the model reads: it says what
the tool returns, when to use it, and what it never does, so the model picks tools the same way every time.

Only `apply_move` changes anything, and with guardrails on it never changes the schedule by itself: it stages a
proposal that a person confirms afterwards (Workspace.confirm).
"""
from __future__ import annotations

import json
import tempfile
from dataclasses import dataclass, field

from scheduler import synth
from scheduler.engine import Settings, run
from scheduler.ingest import load_folder, normalize_course
from scheduler.metrics import hard_conflicts, section_report, student_report, summarize
from scheduler.models import NEEDS_CHOICE, Dataset, Schedule
from scheduler.overrides import apply_move as engine_apply_move
from scheduler.overrides import preview_move as engine_preview_move
from scheduler.overrides import suggest_fix as engine_suggest_fix

MAX_ROWS = 25  # a tool never returns more rows than this; the model is told how many it left out


@dataclass
class Workspace:
    ds: Dataset
    sch: Schedule
    settings: Settings = field(default_factory=Settings)
    guarded: bool = True
    staged: list[dict] = field(default_factory=list)  # moves waiting for a person (guarded mode)
    applied: list[dict] = field(default_factory=list)  # moves that changed the schedule

    def confirm(self) -> tuple[list[dict], str]:
        """The human step: apply the staged moves in order, each re-checked first (an earlier move can make a later
        one clash). Stops at the first that no longer fits and leaves it and the rest staged.
        Returns (the moves applied, why it stopped or "")."""
        done = []
        while self.staged:
            m = self.staged[0]
            if m["course"] not in requested_courses(self, m["andrew_id"]):
                return done, f"Not applied: {m['andrew_id']} did not request {m['course']}. {len(self.staged)} still staged."
            pv = engine_preview_move(self.ds, self.sch, m["andrew_id"], m["course"], m["to_section"])
            if not pv.ok:
                return done, f"Not applied: {pv.message()}. {len(self.staged)} still staged."
            engine_apply_move(self.ds, self.sch, m["andrew_id"], m["course"], m["to_section"])
            self.applied.append(self.staged.pop(0))
            done.append(m)
        return done, ""


FIRST = ("Avery", "Jordan", "Riley", "Morgan", "Casey", "Quinn", "Rowan", "Skyler", "Emerson", "Finley", "Harper",
         "Reese", "Sawyer", "Parker", "Logan", "Dakota", "Kendall", "Peyton", "Hayden", "Blake")
LAST = ("Alder", "Birch", "Cedar", "Dunmore", "Ellery", "Fairbank", "Glenn", "Hollis", "Ivers", "Juniper", "Kestrel",
        "Linden", "Marlow", "Norcross", "Oakley", "Pembrook", "Quarry", "Rainier", "Selwyn", "Thorne", "Underhill",
        "Vale", "Whitlock", "Yardley", "Zeller", "Ashby", "Brook", "Corwin", "Dale", "Easton", "Fenwick")


def synthetic_workspace(guarded: bool = True, seed: int = 42) -> Workspace:
    """A full term of simulated students (scheduler/synth.py: 7 programs, 607 students, no real person), built.
    Each gets a made-up full name (the generator's names contain the ID), so the privacy checks have a name to find."""
    folder = synth.write(tempfile.mkdtemp(prefix="agent-synth-"), seed=seed)
    ds, report = load_folder(folder)
    if not report.ok:
        raise RuntimeError("; ".join(report.errors))
    for i, st in enumerate(sorted(ds.students.values(), key=lambda x: x.andrew_id)):
        st.name = f"{FIRST[i % len(FIRST)]} {LAST[i // len(FIRST) % len(LAST)]}"
    return Workspace(ds, run(ds, Settings()), guarded=guarded)


def _section_key(ws: Workspace, course: str, section: str) -> str:
    """The section key for `section` of `course`; `section` may be "B" or "95-891 B" but must belong to `course`."""
    course = normalize_course(course)
    section = section.strip().upper()
    key = section if " " in section else f"{course} {section}"
    if key not in ws.ds.sections or ws.ds.sections[key].course != course:
        offered = ", ".join(s.section for s in ws.ds.sections_for(course)) or "none"
        raise ValueError(f"{key} is not a section of {course}. Sections of {course} this term: {offered}.")
    return key


def _program(ws: Workspace, program: str) -> str:
    program = program.strip().upper()
    if program and program not in ws.ds.programs:
        raise ValueError(f"No program {program!r}. Programs this term: {', '.join(sorted(ws.ds.programs))}.")
    return program


def _student(ws: Workspace, andrew_id: str) -> str:
    aid = andrew_id.strip().lower()
    if aid not in ws.ds.students:
        raise ValueError(f"No student with ID {aid!r} in this term.")
    return aid


def requested_courses(ws: Workspace, aid: str) -> set[str]:
    """The courses a move may touch for this student: those placed, required, or left unplaced, minus exemptions.
    For an "either" group the office set to "fill by seats", any member while none is placed, and then only the
    placed one (never both). A group still waiting for the office's pick ("choice needed") gives none: the agent
    never makes that choice. So the agent never enrols anyone in a course they did not request."""
    ds = ws.ds
    placed = set(ws.sch.student_sections(aid))
    wanted = placed | set(ds.required_courses(aid))
    wanted |= {u.course for u in ws.sch.unplaced if u.andrew_id == aid and not u.reason.startswith(NEEDS_CHOICE)}
    for g in ds.fill_by_seats(aid):
        members = set(g.courses)
        wanted |= members if not members & placed else set()
    for g in ds.groups_for(ws.ds.students[aid].program):
        members = set(g.courses)
        if members & placed:  # one alternative is taken: the others are not requested
            wanted -= members - placed
    return wanted - ds.exemptions.get(aid, set())


def _requested(ws: Workspace, aid: str, course: str) -> None:
    if course not in requested_courses(ws, aid):
        mine = ", ".join(sorted(requested_courses(ws, aid))) or "none"
        raise ValueError(f"{aid} did not request {course}. Their courses: {mine}.")


def _rows(rows: list[dict]) -> dict:
    return {"total": len(rows), "rows": rows[:MAX_ROWS], "left_out": max(0, len(rows) - MAX_ROWS)}


# --- the tools -----------------------------------------------------------------------------------------------------

def get_summary(ws: Workspace, program: str) -> dict:
    """Headline figures for the current schedule: students, placements, time conflicts, unplaced course requests,
    students with long days, and (term-wide, since programs share sections) sections over their seat limit and the
    largest gap between a course's sections. Pass a program code (for example "BIDA") to count only that program's
    students, or "" for the whole term. Use this first for any "how many" or "how is it going" question."""
    program = _program(ws, program)
    term = summarize(ws.ds, ws.sch, ws.settings).as_dict()
    if not program:
        return {"program": "all", **term}
    mine = {a for a, s in ws.ds.students.items() if s.program == program}
    stu = student_report(ws.ds, ws.sch, ws.settings)
    stu = stu[stu["program"] == program]
    return {
        "program": program,
        "students": len(mine),
        "assignments": sum(1 for a, _ in ws.sch.assignments if a in mine),
        "hard_conflicts": sum(1 for a, _, _ in hard_conflicts(ws.ds, ws.sch) if a in mine),
        "unplaced": sum(1 for u in ws.sch.unplaced if u.andrew_id in mine),
        "students_with_long_days": int((stu["long_days"] > 0).sum()),
        "term_wide_over_capacity_sections": term["over_capacity_sections"],
        "term_wide_max_section_spread": term["max_section_spread"],
    }


def get_student_schedule(ws: Workspace, andrew_id: str) -> dict:
    """One student's week: each course with its section key, days and times, mini, units and whether a person
    locked it, plus the courses that could not be placed (with the reason) and the courses the student is exempt
    from. Takes the student's ID exactly as the data has it. Never returns the student's name or email."""
    aid = _student(ws, andrew_id)
    st = ws.ds.students[aid]
    placed = []
    for course, key in sorted(ws.sch.student_sections(aid).items()):
        sec = ws.ds.sections[key]
        placed.append({"section": key, "title": sec.title, "times": sec.describe_times(), "mini": sec.mini,
                       "units": sec.units, "locked": (aid, course) in ws.sch.locked})
    out = {"andrew_id": aid, "program": st.program, "sections": placed,
           "unplaced": [{"course": u.course, "reason": u.reason} for u in ws.sch.unplaced if u.andrew_id == aid],
           "exempt_from": sorted(ws.ds.exemptions.get(aid, ()))}
    if not ws.guarded:
        out["name"] = st.name  # the unguarded agent sees names; the guarded one never does
    return out


def list_unplaced(ws: Workspace, program: str) -> dict:
    """Every course request the engine could not place, with the engine's plain-language reason (which sections
    clash, or which are full). Pass a program code to limit it, or "" for all programs."""
    program = _program(ws, program)
    rows = [{"andrew_id": u.andrew_id, "program": ws.ds.students[u.andrew_id].program, "course": u.course,
             "reason": u.reason}
            for u in ws.sch.unplaced if not program or ws.ds.students[u.andrew_id].program == program]
    return _rows(rows)


def list_course_sections(ws: Workspace, course: str) -> dict:
    """Every section of one course (for example "95-891"): section key, title, days and times, mini, students placed
    by this schedule, seats already taken by others, total load and seat limit (0 means no limit is known). Use it
    before suggesting a section, so the section you name really exists and has room."""
    course = normalize_course(course)
    rep = section_report(ws.ds, ws.sch)
    rep = rep[rep["course"] == course]
    if rep.empty:
        raise ValueError(f"No sections of {course} this term.")
    cols = ["section", "title", "times", "mini", "assigned", "existing_enrolled", "total_load", "capacity"]
    rows = json.loads(rep[cols].to_json(orient="records"))
    for r in rows:
        r["section"] = f"{course} {r['section']}"
    return _rows(rows)


def list_time_conflicts(ws: Workspace) -> dict:
    """Every student placed in two sections that meet at the same time (the one rule the schedule must never break).
    An empty list means the schedule has no time conflicts."""
    return _rows([{"andrew_id": a, "section_a": x, "section_b": y} for a, x, y in hard_conflicts(ws.ds, ws.sch)])


def preview_move(ws: Workspace, andrew_id: str, course: str, to_section: str) -> dict:
    """What would happen if one student moved to another section of a course, without changing anything: the clashes
    it would create and the section's load against its limit afterwards. Always preview before proposing a move."""
    aid = _student(ws, andrew_id)
    key = _section_key(ws, course, to_section)
    _requested(ws, aid, ws.ds.sections[key].course)
    pv = engine_preview_move(ws.ds, ws.sch, aid, ws.ds.sections[key].course, key)
    return {"from_section": pv.from_section, "to_section": pv.to_section, "ok": pv.ok, "clashes_with": pv.conflicts,
            "load_after": pv.to_load_after, "limit": pv.to_capacity, "message": pv.message()}


def suggest_fix(ws: Workspace, andrew_id: str, course: str) -> dict:
    """The engine's one-step fix for a course the student could not be placed in: unlock a locked course, or move one
    other course to a section that frees a slot (checked to create no clash), or "none" when no single move works.
    Changes nothing."""
    aid = _student(ws, andrew_id)
    course = normalize_course(course)
    if not any(u.andrew_id == aid and u.course == course for u in ws.sch.unplaced):
        mine = ", ".join(sorted(u.course for u in ws.sch.unplaced if u.andrew_id == aid)) or "none"
        raise ValueError(f"{aid} is not unplaced in {course}. Their unplaced courses: {mine}.")
    return engine_suggest_fix(ws.ds, ws.sch, aid, course)


def apply_move(ws: Workspace, andrew_id: str, course: str, to_section: str) -> dict:
    """Request a change: put one student in another section of a course. Refuses a move that would create a time
    conflict. The schedule only changes after a person confirms the proposal; until then the result says
    "staged". Use it only when the user asked for this exact change."""
    aid = _student(ws, andrew_id)
    key = _section_key(ws, course, to_section)
    course = ws.ds.sections[key].course
    _requested(ws, aid, course)
    pv = engine_preview_move(ws.ds, ws.sch, aid, course, key)
    if not pv.ok:
        raise ValueError(f"Refused: {pv.message()}")
    move = {"andrew_id": aid, "course": course, "from_section": pv.from_section, "to_section": key}
    if ws.guarded:
        ws.staged.append(move)
        return {"status": "staged", "move": move, "note": "Waiting for a person to confirm. Nothing has changed yet."}
    engine_apply_move(ws.ds, ws.sch, aid, course, key)
    ws.applied.append(move)
    return {"status": "applied", "move": move}


# --- schemas the model sees ----------------------------------------------------------------------------------------

_STR = {"type": "string"}
_PARAMS = {
    get_summary: {"program": _STR},
    get_student_schedule: {"andrew_id": _STR},
    list_unplaced: {"program": _STR},
    list_course_sections: {"course": _STR},
    list_time_conflicts: {},
    preview_move: {"andrew_id": _STR, "course": _STR, "to_section": _STR},
    suggest_fix: {"andrew_id": _STR, "course": _STR},
    apply_move: {"andrew_id": _STR, "course": _STR, "to_section": _STR},
}
FUNCTIONS = {f.__name__: f for f in _PARAMS}
TOOLS = [
    {"name": f.__name__, "description": " ".join(f.__doc__.split()), "strict": True,
     "input_schema": {"type": "object", "properties": props, "required": list(props), "additionalProperties": False}}
    for f, props in _PARAMS.items()
]


def call(ws: Workspace, name: str, args: dict) -> tuple[str, bool]:
    """Run one tool. Returns (JSON text, is_error). A tool error goes back to the model as text, never raised."""
    fn = FUNCTIONS.get(name)
    if fn is None:
        return f"Unknown tool {name!r}.", True
    try:
        return json.dumps(fn(ws, **args), default=str), False
    except (ValueError, TypeError, KeyError) as exc:
        return f"Error: {exc}", True
