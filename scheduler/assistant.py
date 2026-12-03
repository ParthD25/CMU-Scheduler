"""Built-in schedule assistant.

A small, deterministic, local question-answering layer over the current
schedule. It never sends data anywhere and never changes the schedule: a
"move" request only previews the change, which the user then applies in the
Review tab. This keeps the office in control (no opaque automation).
"""
from __future__ import annotations

import re
from dataclasses import dataclass

import pandas as pd

from .engine import Settings
from .ingest import normalize_course
from .metrics import hard_conflicts, section_report, student_report, summarize
from .models import Dataset, Schedule
from .overrides import preview_move

HELP = """I can answer questions about the current schedule. Try:
- `summary` or `summary BIDA`
- `unplaced` or `unplaced MISM`
- `schedule abc123` (one student's sections)
- `sections 95-891` (section loads for a course)
- `over capacity`
- `long days`
- `conflicts`
- `exempt 95-796` (who is exempt from a course)
- `move abc123 95-891 to B` (preview only, apply it in the Review tab)"""

COURSE_RE = re.compile(r"\b(\d{2}-?\d{3})\b")


@dataclass
class Answer:
    text: str
    table: pd.DataFrame | None = None


def _program(q: str, ds: Dataset) -> str | None:
    for p in ds.programs:
        if re.search(rf"\b{re.escape(p.lower())}\b", q):
            return p
    return None


def _student(q: str, ds: Dataset) -> str | None:
    for tok in re.findall(r"[a-z][a-z0-9]{1,15}", q):
        if tok in ds.students:
            return tok
    return None


def ask(question: str, ds: Dataset, sch: Schedule, settings: Settings | None = None) -> Answer:
    q = question.strip().lower()
    if not q or q in ("help", "?", "hi", "hello"):
        return Answer(HELP)
    program = _program(q, ds)
    course_m = COURSE_RE.search(q)
    course = normalize_course(course_m.group(1)) if course_m else None

    if q.startswith("move"):
        m = re.match(r"move\s+(\S+)\s+(\d{2}-?\d{3})\s+(?:to\s+)?(?:sec(?:tion)?\s+)?(\S+)", q)
        if not m:
            return Answer("Usage: `move <andrew id> <course> to <section>`")
        aid, crs, sec = m.group(1), normalize_course(m.group(2)), m.group(3).upper()
        if aid not in ds.students:
            return Answer(f"I don't know student `{aid}`.")
        try:
            pv = preview_move(ds, sch, aid, crs, f"{crs} {sec}")
        except ValueError as exc:
            return Answer(str(exc))
        return Answer(f"Preview for {aid}: {pv.from_section or '(none)'} → {pv.to_section}. {pv.message()} "
                      "Apply it in the **Review & override** tab.")

    if "unplaced" in q or "not placed" in q or "missing" in q:
        rows = [u.__dict__ for u in sch.unplaced if not program or ds.students[u.andrew_id].program == program]
        if not rows:
            return Answer(f"Everyone{' in ' + program if program else ''} is fully placed.")
        return Answer(f"{len(rows)} unplaced course request(s){' in ' + program if program else ''}:", pd.DataFrame(rows))

    if "conflict" in q:
        rows = hard_conflicts(ds, sch)
        if not rows:
            return Answer("No time conflicts in the current schedule.")
        return Answer(f"{len(rows)} conflict(s):", pd.DataFrame(rows, columns=["andrew_id", "section_a", "section_b"]))

    if "capacity" in q or "overcap" in q or "full" in q:
        sec = section_report(ds, sch)
        over = sec[sec["over_capacity"]]
        if over.empty:
            return Answer("No section is over room capacity.")
        return Answer(f"{len(over)} section(s) over their max. Each is flagged with why; move students, or ask for a larger room cap in the Student Services Suite:",
                      over[["course", "section", "total_load", "capacity"]])

    if "long day" in q:
        stu = student_report(ds, sch, settings)
        stu = stu[stu["long_days"] > 0]
        if program:
            stu = stu[stu["program"] == program]
        if stu.empty:
            return Answer("No student has an overly long day.")
        return Answer(f"{len(stu)} student(s) have at least one long day:", stu[["andrew_id", "program", "long_days"]])

    if "exempt" in q:
        if course:
            ids = sorted(a for a, cs in ds.exemptions.items() if course in cs)
            return Answer(f"{len(ids)} student(s) exempt from {course}.", pd.DataFrame({"andrew_id": ids}))
        rows = [{"andrew_id": a, "courses": ", ".join(sorted(cs))} for a, cs in sorted(ds.exemptions.items())]
        return Answer(f"{len(rows)} student(s) with exemptions.", pd.DataFrame(rows))

    aid = _student(q, ds)
    if aid:
        st = ds.students[aid]
        rows = []
        for c, key in sorted(sch.student_sections(aid).items()):
            sec = ds.sections[key]
            rows.append({"course": c, "title": sec.title, "section": sec.section, "mini": sec.mini,
                         "times": sec.describe_times(), "units": sec.units, "locked": (aid, c) in sch.locked})
        missing = [u.course for u in sch.unplaced if u.andrew_id == aid]
        extra = f" Unplaced: {', '.join(missing)}." if missing else ""
        ex = ds.exemptions.get(aid)
        extra += f" Exempt from: {', '.join(sorted(ex))}." if ex else ""
        return Answer(f"**{aid}** ({st.program}): {sum(r['units'] for r in rows)} units scheduled.{extra}",
                      pd.DataFrame(rows))

    if course:
        sec = section_report(ds, sch)
        sec = sec[sec["course"] == course]
        if sec.empty:
            return Answer(f"No sections of {course} this term.")
        # PR 3 (2026-11-10): the spread is the course's gap from target, one decimal (balance.course_gap)
        return Answer(f"{course} {sec['title'].iloc[0]}: spread {float(sec['course_spread'].max()):g} seat(s) from its targets.",
                      sec[["section", "mini", "times", "assigned", "existing_enrolled", "total_load", "capacity"]])

    if "summary" in q or "status" in q or "how many" in q or program:
        if program:
            sub_students = {a: s for a, s in ds.students.items() if s.program == program}
            sub = Dataset(ds.sections, sub_students, ds.programs, ds.exemptions)
            sub_sch = Schedule({k: v for k, v in sch.assignments.items() if k[0] in sub_students}, sch.locked,
                               [u for u in sch.unplaced if u.andrew_id in sub_students])
            s = summarize(sub, sub_sch, settings)
        else:
            s = summarize(ds, sch, settings)
        return Answer(f"Summary{' for ' + program if program else ''}:", pd.DataFrame([s.as_dict()]).T.rename(columns={0: "value"}))

    return Answer("Sorry, I didn't understand that.\n\n" + HELP)
