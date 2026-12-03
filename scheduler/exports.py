"""Exports for S3 roster entry and advisor distribution, plus re-import of edited sheets."""
from __future__ import annotations

import io
import math
import re
import zipfile
from pathlib import Path

import pandas as pd

from . import validator
from .engine import Settings
from .ingest import _txt, normalize_andrew_id, normalize_course, read_table
from .metrics import section_report, student_report, tracks_differ
from .models import DAY_NAMES, DAYS, Dataset, Meeting, Schedule
from .timeparse import fmt_time

ASSIGNMENT_COLUMNS = ["andrew_id", "name", "program", "course", "title", "section", "mini", "units", "times", "locked"]
# The student report's `track` column (present only when an uploaded program code was mapped to another program)
# gets a plain-words header on every sheet.
TRACK_HEADER = "track (as uploaded)"
_PLAIN_HEADERS = {"track": TRACK_HEADER}


def _student_name(ds: Dataset | None, aid: str) -> str:
    st = ds.students.get(aid) if ds else None
    return (st.name if st else "") or ""


def assignments_frame(ds: Dataset, sch: Schedule, program: str | None = None) -> pd.DataFrame:
    """One row per assignment. A "track (as uploaded)" column follows `program` only when some student's uploaded
    program code was mapped to another program, so the office can see what the Master sheet said."""
    show_track = tracks_differ(ds)
    columns = ASSIGNMENT_COLUMNS[:3] + ([TRACK_HEADER] if show_track else []) + ASSIGNMENT_COLUMNS[3:]
    rows = []
    for (aid, course), key in sorted(sch.assignments.items()):
        st = ds.students.get(aid)
        if program and (st is None or st.program != program):
            continue
        sec = ds.sections[key]
        rows.append(
            {
                "andrew_id": aid,
                "name": _student_name(ds, aid),
                "program": st.program if st else "",
                **({TRACK_HEADER: (st.track or st.program) if st else ""} if show_track else {}),
                "course": course,
                "title": sec.title,
                "section": sec.section,
                "mini": sec.mini,
                "units": sec.units,
                "times": sec.describe_times(),
                "locked": (aid, course) in sch.locked,
            }
        )
    return pd.DataFrame(rows, columns=columns)


def assignments_csv(ds: Dataset, sch: Schedule) -> str:
    """assignments.csv; text starting with = + - @ tab or CR gets a leading ' so a spreadsheet never runs it."""
    guard = lambda v: f"'{v}" if isinstance(v, str) and v[:1] in ("=", "+", "-", "@", "\t", "\r") else v  # noqa: E731
    return assignments_frame(ds, sch).map(guard).to_csv(index=False, lineterminator="\n")


def assignments_workbook(ds: Dataset, sch: Schedule, stamp: list[str] | None = None) -> bytes:
    """XLSX working copy of assignments: Assignments + Unplaced sheets (and Cover when stamped)."""
    buf = io.BytesIO()
    with pd.ExcelWriter(buf, engine="openpyxl") as xw:
        _cover(xw, stamp)
        assignments_frame(ds, sch).to_excel(xw, sheet_name="Assignments", index=False)
        unplaced_frame(sch, ds).to_excel(xw, sheet_name="Unplaced", index=False)
        _no_formulas(xw.book)
    return buf.getvalue()


def _no_formulas(book) -> None:
    """The engine never writes formulas: keep uploaded text that starts with "=" as text (openpyxl would not)."""
    for ws in book.worksheets:
        for row in ws.iter_rows():
            for c in row:
                if c.data_type == "f":
                    c.data_type = "s"


def unplaced_frame(sch: Schedule, ds: Dataset | None = None, program: str | None = None) -> pd.DataFrame:
    rows = [
        {"andrew_id": u.andrew_id, "name": _student_name(ds, u.andrew_id),
         "program": ds.students[u.andrew_id].program if ds else "",
         "course": u.course, "reason": u.reason}
        for u in sch.unplaced
        if not program or (ds and ds.students[u.andrew_id].program == program)
    ]
    return pd.DataFrame(rows, columns=["andrew_id", "name", "program", "course", "reason"])


def timetable_frame(ds: Dataset, sch: Schedule, program: str | None = None) -> pd.DataFrame:
    """Wide view: one row per student, one column per course, cell = section."""
    df = assignments_frame(ds, sch, program)
    if df.empty:
        return df
    wide = df.pivot_table(index=["andrew_id", "name", "program"], columns="course", values="section", aggfunc="first")
    return wide.reset_index().fillna("")


def _safe_sheet(name: str) -> str:
    return re.sub(r"[\[\]:*?/\\]", "-", name)[:31]


def _sheet(df: pd.DataFrame) -> pd.DataFrame:
    """A report frame with its plain-words headers (see _PLAIN_HEADERS) for a worksheet."""
    return df.rename(columns=_PLAIN_HEADERS)


def _cover(xw: pd.ExcelWriter, stamp: list[str] | None) -> None:
    """First sheet "Cover" with the stamp lines (term, run, DRAFT / PRACTICE / data mode), if any."""
    if stamp:
        pd.DataFrame({"": stamp}).to_excel(xw, sheet_name="Cover", index=False, header=False)


def s3_rosters_text(ds: Dataset, sch: Schedule) -> str:
    """Plain text: one block per course section with Andrew IDs, ready to paste into S3."""
    blocks = []
    by_section: dict[str, list[str]] = {}
    for (aid, _), key in sch.assignments.items():
        by_section.setdefault(key, []).append(aid)
    for key in sorted(by_section):
        sec = ds.sections[key]
        ids = sorted(by_section[key])
        lines = [f"{aid}\t{_student_name(ds, aid)}".rstrip() for aid in ids]
        blocks.append(f"### {key}  {sec.title}  ({len(ids)} students)\n" + "\n".join(lines))
    return "\n\n".join(blocks) + "\n"


def s3_rosters_workbook(ds: Dataset, sch: Schedule, stamp: list[str] | None = None) -> bytes:
    """XLSX: an index sheet plus one sheet per course section listing Andrew IDs."""
    by_section: dict[str, list[str]] = {}
    for (aid, _), key in sch.assignments.items():
        by_section.setdefault(key, []).append(aid)
    buf = io.BytesIO()
    with pd.ExcelWriter(buf, engine="openpyxl") as xw:
        _cover(xw, stamp)
        index = pd.DataFrame(
            [
                {"section": key, "title": ds.sections[key].title, "students": len(ids),
                 "capacity": ds.sections[key].capacity or None,
                 "existing_enrolled": ds.sections[key].enrolled}
                for key, ids in sorted(by_section.items())
            ]
        )
        index.to_excel(xw, sheet_name="Index", index=False)
        for key in sorted(by_section):
            rows = [{"andrew_id": aid, "name": _student_name(ds, aid)} for aid in sorted(by_section[key])]
            pd.DataFrame(rows, columns=["andrew_id", "name"]).to_excel(xw, sheet_name=_safe_sheet(key), index=False)
        _no_formulas(xw.book)
    return buf.getvalue()


BELOW_TARGET_HEADER = "Below target"
BELOW_TARGET_FILL = "F8C9C9"  # light red, the Section capacity workbook's OVER MAX red


def _below_target(stu: pd.DataFrame) -> pd.Series | None:
    """"Below by 12" for a student under the core unit target, "" otherwise; None when no program has a target (the
    report has no units_vs_target column then)."""
    if "units_vs_target" not in stu.columns:
        return None
    gap = stu["units_vs_target"]
    return gap.map(lambda v: f"Below by {int(-v)}" if v is not None and v == v and v < 0 else "")


def _fill_rows(ws, rows: list[int], color: str) -> None:
    from openpyxl.styles import PatternFill

    fill = PatternFill("solid", fgColor=color)
    for r in rows:
        for c in ws[r]:
            c.fill = fill


# ---- round 9: per-section rosters for the professor -----------------------------------------------------------------

CMU_EMAIL_DOMAIN = "andrew.cmu.edu"
PLACEHOLDER_ID = re.compile(r"row\d{4,}")  # a Test term's blank Andrew ID (school_bundle: rowNNNN): no address
ROSTER_COLUMNS = ["Andrew ID", "Name", "CMU email", "Program", "Meetings", "Room", "Mini / units"]
SECTION_COLUMNS = ["Course", "Section", "Title", "Mini", "Units", "Meets", "Room", "Students"]
_MINI_WORDS = {"1": "Mini 1", "2": "Mini 2", "F": "Full semester"}


def cmu_email(andrew_id: str) -> str:
    """``abc1@andrew.cmu.edu``; "" for a placeholder ID (rowNNNN) or none: it is nobody's address."""
    aid = (andrew_id or "").strip().lower()
    return "" if not aid or PLACEHOLDER_ID.fullmatch(aid) else f"{aid}@{CMU_EMAIL_DOMAIN}"


def section_students(sch: Schedule) -> dict[str, list[str]]:
    """Section key -> the Andrew IDs this schedule places there, sorted."""
    by: dict[str, list[str]] = {}
    for (aid, _), key in sch.assignments.items():
        by.setdefault(key, []).append(aid)
    return {k: sorted(v) for k, v in sorted(by.items())}


def section_roster_rows(ds: Dataset, sch: Schedule, key: str) -> list[dict]:
    """One row per student in the section: Andrew ID, name, CMU email, program, meetings, room, mini / units."""
    sec = ds.sections[key]
    meets = sec.describe_times()
    mini_units = f"{_MINI_WORDS.get(sec.mini, sec.mini)} · {sec.units} units"
    rows = []
    for aid in section_students(sch).get(key, []):
        st = ds.students.get(aid)
        rows.append({"Andrew ID": aid, "Name": _student_name(ds, aid), "CMU email": cmu_email(aid),
                     "Program": st.program if st else "", "Meetings": meets, "Room": sec.room, "Mini / units": mini_units})
    return rows


def section_roster_workbook(ds: Dataset, sch: Schedule, key: str, stamp: list[str] | None = None) -> bytes:
    """section_roster.xlsx (round 9): one section's roster for its professor. Cover (the run and data-mode stamps),
    a Section sheet (course, section, title, mini, units, meets, room, students) and a Roster sheet."""
    sec = ds.sections[key]
    rows = section_roster_rows(ds, sch, key)
    buf = io.BytesIO()
    with pd.ExcelWriter(buf, engine="openpyxl") as xw:
        _cover(xw, stamp)
        pd.DataFrame([{"Course": sec.course, "Section": sec.section, "Title": sec.title,
                       "Mini": _MINI_WORDS.get(sec.mini, sec.mini), "Units": sec.units, "Meets": sec.describe_times(),
                       "Room": sec.room, "Students": len(rows)}], columns=SECTION_COLUMNS).to_excel(
            xw, sheet_name="Section", index=False)
        pd.DataFrame(rows, columns=ROSTER_COLUMNS).to_excel(xw, sheet_name="Roster", index=False)
        ws = xw.sheets["Roster"]
        for col, width in zip("ABCDEFG", (12, 28, 26, 14, 30, 14, 22)):
            ws.column_dimensions[col].width = width
        ws.freeze_panes = "A2"
        _no_formulas(xw.book)
    return buf.getvalue()


def roster_entry_name(key: str, prefix: str = "") -> str:
    """The zip entry (and the single file's stem): "TEST_95-703 A roster.xlsx"."""
    return f"{prefix}{re.sub(r'[^A-Za-z0-9 -]+', '_', key)} roster.xlsx"


def section_rosters_zip(ds: Dataset, sch: Schedule, stamp: list[str] | None = None, prefix: str = "") -> bytes:
    """section_rosters.zip (round 9): one section_roster workbook per section with students in this schedule."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for key in section_students(sch):
            if key in ds.sections:
                zf.writestr(roster_entry_name(key, prefix), section_roster_workbook(ds, sch, key, stamp))
    return buf.getvalue()


def program_workbook(ds: Dataset, sch: Schedule, program: str, settings: Settings | None = None,
                     stamp: list[str] | None = None) -> bytes:
    """Advisor workbook for one program."""
    prog = ds.programs.get(program)
    stu = student_report(ds, sch, settings)
    stu = stu[stu["program"] == program]
    courses = set(prog.core_courses) if prog else set()
    mine = {k for (a, _), k in sch.assignments.items() if ds.students.get(a) and ds.students[a].program == program}
    sec = section_report(ds, sch, place_tba=settings.place_tba if settings else True)
    sec = sec[sec["course"].isin(courses) | (sec["course"] + " " + sec["section"]).isin(mine)]
    # issue #114: a row shows the load and the max of the side that binds (its own, or the shared max when the pool is
    # the tighter side), as the figure and the gates read it. PR 4a.1 review (minor 10): a section in a room past its
    # seats and one past its max are two things (a room's seats are never overridden), so each row says which in a
    # Status column (OVER ROOM first, as in the Section capacity workbook) and the Cover counts them apart
    over = sec[sec["capacity_status"].isin(("over", "over_room"))].assign(
        total_load=lambda d: d["seat_load"], capacity=lambda d: d["seat_max"],
        status=lambda d: d["capacity_status"].map(lambda c: _STATUS_LABEL.get(c, c)),
        _rank=lambda d: d["capacity_status"].map(lambda c: _STATUS_RANK.get(c, 9)),
    ).sort_values(["_rank", "course", "section"], kind="stable")[
        ["course", "section", "title", "status", "total_load", "capacity", "over_by", "shared_with", "capacity_note"]
    ].rename(columns={"course": "Course", "section": "Section", "title": "Title", "status": "Status", "total_load": "Enrolled",
                      "capacity": "Max", "over_by": "Over by", "shared_with": "Cross-listed with", "capacity_note": "Why"})
    over_line = [_over_cover_line(over["Status"])] if len(over) else []
    # round 9: students below the core unit target (metrics.units_vs_target, units + freed - target) are named on the
    # Cover, get a "Below target" column and a light red row on 'Units & flags'; no target on file, no column
    below = _below_target(stu)
    if below is not None:
        stu = stu.assign(**{BELOW_TARGET_HEADER: below})
    n_below = int((below != "").sum()) if below is not None else 0
    below_line = [f"{n_below} student(s) below the unit target — see 'Units & flags'"] if n_below else []
    buf = io.BytesIO()
    with pd.ExcelWriter(buf, engine="openpyxl") as xw:
        _cover(xw, [*(stamp or []), *over_line, *below_line] or None)
        timetable_frame(ds, sch, program).to_excel(xw, sheet_name="Timetable", index=False)
        assignments_frame(ds, sch, program).to_excel(xw, sheet_name="Details", index=False)
        _sheet(stu).to_excel(xw, sheet_name="Units & flags", index=False)
        if n_below:
            _fill_rows(xw.sheets["Units & flags"], [i for i, b in enumerate(below, start=2) if b], BELOW_TARGET_FILL)
        unplaced_frame(sch, ds, program).to_excel(xw, sheet_name="Needs attention", index=False)
        over.to_excel(xw, sheet_name="Over max", index=False)  # advisors must not promise these seats
        _sections_sheet(sec).to_excel(xw, sheet_name="Section loads", index=False)
        contacts = pd.DataFrame(
            [
                {"field": "To (advisors)", "value": prog.advisor_emails if prog else ""},
                {"field": "CC (program directors)", "value": prog.director_emails if prog else ""},
                {"field": "Subject", "value": f"{program} first-semester schedules"},
                {
                    "field": "Note",
                    "value": "Students listed with freed units (exemptions) may need extra electives.",
                },
            ]
        )
        contacts.to_excel(xw, sheet_name="Contacts", index=False)
        _no_formulas(xw.book)
    return buf.getvalue()


def schedule_workbook(ds: Dataset, sch: Schedule, settings: Settings | None = None,
                      stamp: list[str] | None = None) -> bytes:
    """Full working copy: assignments (re-importable), unplaced, section and student reports."""
    buf = io.BytesIO()
    with pd.ExcelWriter(buf, engine="openpyxl") as xw:
        _cover(xw, stamp)
        assignments_frame(ds, sch).to_excel(xw, sheet_name="Assignments", index=False)
        unplaced_frame(sch, ds).to_excel(xw, sheet_name="Unplaced", index=False)
        _sections_sheet(section_report(ds, sch, place_tba=settings.place_tba if settings else True)).to_excel(xw, sheet_name="Sections", index=False)
        _sheet(student_report(ds, sch, settings)).to_excel(xw, sheet_name="Students", index=False)
        _no_formulas(xw.book)
    return buf.getvalue()


# PR 4a.1 (GAP 2): "OVER ROOM" (a section in a room past its seats: the figure's room events, Occupancy.room_events)
# ranks first and is red, ahead of "OVER MAX"; the Sections sheet, Section loads and the Section capacity workbook say it
_STATUS_LABEL = {"over_room": "OVER ROOM", "over": "OVER MAX", "full": "At max", "near": "Near max", "ok": "OK",
                 "unknown": "Max unknown"}


def _sections_sheet(sec: pd.DataFrame) -> pd.DataFrame:
    """The Sections sheet of schedule.xlsx: the same status words as the Section capacity workbook (QA F21), and the
    cross-listed column named for what it is. The JSON report keeps the raw codes for the browser."""
    out = sec.copy()
    if "capacity_status" in out:
        out["capacity_status"] = out["capacity_status"].map(lambda c: _STATUS_LABEL.get(c, c))
    return out.rename(columns={"capacity_status": "status", "shared_with": "cross_listed_with"})
_STATUS_RANK = {"over_room": 0, "over": 1, "full": 2, "near": 3, "ok": 4, "unknown": 5}
_RED = (0, 1)  # OVER ROOM and OVER MAX


def _over_cover_line(status: pd.Series) -> str:
    """The program workbook's Cover line for its 'Over max' sheet (PR 4a.1 review, minor 10): the sections past their
    max and the sections past their room's seats counted apart, "2 section(s) over the max; 1 section(s) over their
    room's seats — see the 'Over max' sheet; don't promise a seat there"."""
    rooms = int((status == _STATUS_LABEL["over_room"]).sum())
    maxes = len(status) - rooms
    parts = [*([f"{maxes} section(s) over the max"] if maxes else []),
             *([f"{rooms} section(s) over their room's seats"] if rooms else [])]
    return f"{'; '.join(parts)} — see the 'Over max' sheet; don't promise a seat there"


def _seats(value) -> int | None:
    """A seat count from a report column where "unknown" is None, or NaN once pandas has made the column numeric
    (NaN is truthy and int(NaN) raises, which once made this export fail for a term with one section without a max)."""
    return int(value) if value is not None and value == value and value else None


def section_capacity_rows(ds: Dataset, sch: Schedule) -> list[dict]:
    """Every section with enrolled / max, over- and near-capacity first (most over first, then fullest). "Max" is the
    limit (Maximum Enrollment, else the room); "Room seats" the room's seats when known, for the eye only. A section
    sharing its room and time is counted with the others against the shared max (round 2, #114: the room's seats when
    known), else the sum of their maxes (round 9, QA
    D1) when that pool is the tighter side (issue #114): then its "Max" is the shared max; otherwise its own."""
    rep = section_report(ds, sch)
    rows = []
    for r in rep.to_dict("records"):
        cap = _seats(r["seat_max"])
        load = r["seat_load"]  # the side that binds: the section alone, or its shared room counted together
        rows.append({
            "Course": r["course"], "Title": r["title"], "Section": r["section"], "Meets": r["times"],
            "Programs": r["programs"], "Enrolled": r["total_load"], "Existing": r["existing_enrolled"],
            "Placed": r["assigned"], "Max": cap, "Room seats": _seats(r["room_capacity"]),
            "Seats left": (cap - load) if cap else None,
            "Status": _STATUS_LABEL[r["capacity_status"]], "Cross-listed with": r["shared_with"],
            "Why": r["capacity_note"],
            "_rank": _STATUS_RANK[r["capacity_status"]],
            "_fill": (load / cap) if cap else 0,
            "_over": r["over_by"],
        })
    rows.sort(key=lambda x: (x["_rank"], -x["_over"] if x["_rank"] in _RED else 0,
                             -x["_fill"], x["Course"], x["Section"]))
    return rows


def section_capacity_workbook(ds: Dataset, sch: Schedule, stamp: list[str] | None = None) -> bytes:
    """section_capacity.xlsx: one sheet, every section with enrolled/max; OVER ROOM (first) and OVER MAX rows are red."""
    from openpyxl.styles import Font, PatternFill

    cols = ["Course", "Title", "Section", "Meets", "Programs", "Enrolled", "Existing", "Placed", "Max", "Room seats",
            "Seats left", "Status", "Cross-listed with", "Why"]
    rows = section_capacity_rows(ds, sch)
    buf = io.BytesIO()
    with pd.ExcelWriter(buf, engine="openpyxl") as xw:
        _cover(xw, stamp)
        pd.DataFrame([{c: r[c] for c in cols} for r in rows], columns=cols).to_excel(
            xw, sheet_name="Section capacity", index=False)
        ws = xw.sheets["Section capacity"]
        red, amber = PatternFill("solid", fgColor="F8C9C9"), PatternFill("solid", fgColor="FCE9B8")
        for i, r in enumerate(rows, start=2):
            fill = red if r["_rank"] in _RED else amber if r["_rank"] in (2, 3) else None
            if fill:
                for c in ws[i]:
                    c.fill = fill
                    if r["_rank"] in _RED:
                        c.font = Font(bold=True, color="8A1C1C")
        for col, width in zip("ABCDEFGHIJKLMN", (10, 34, 8, 26, 18, 9, 9, 8, 7, 10, 10, 14, 18, 70)):
            ws.column_dimensions[col].width = width
        ws.freeze_panes = "A2"
        _no_formulas(xw.book)
    return buf.getvalue()


def import_rows(source, ds: Dataset) -> list[dict]:
    """Rows of an exported (and possibly hand-edited) Assignments sheet, in file order.

    Each row: {row (spreadsheet row, header = 1), andrew_id, course, section_key, locked (None if the file has no
    locked column), problem}; `problem` is
    None for a usable row, else "unknown section ...", "... is not a section of ...", "unknown student ..." or
    "duplicate row ...".
    Blank rows are skipped. Raises ValueError("missing column ...") if andrew_id, course or section is absent.
    """
    name = getattr(source, "name", str(source))
    df = read_table(source, sheet="Assignments") if str(name).lower().endswith((".xlsx", ".xlsm")) else read_table(source)
    for col in ("andrew_id", "course", "section"):
        if col not in df.columns:
            raise ValueError(f"missing column {col}")
    rows, seen, has_locked = [], set(), "locked" in df.columns
    for i, row in zip(df.index + 2, df.to_dict("records")):
        aid = normalize_andrew_id(_txt(row["andrew_id"]))
        course = normalize_course(_txt(row["course"]))
        section = _txt(row["section"]).upper()
        if not aid or not course or not section or section == "NAN":
            continue
        key = section if section.startswith(f"{course} ") else f"{course} {section}"  # letter or full key
        problem = None
        if key not in ds.sections:
            problem = f"unknown section {key}"
        elif ds.sections[key].course != course:
            # 2026-11-19 (review of #134): a course cell "ABC" with section "DEF X" reads as the key "ABC DEF X", a
            # section of course "ABC DEF". The save refuses that row (store.ts checkAssignments), so the preview
            # rejects it in the same words
            problem = f"{key} is not a section of {course}"
        elif aid not in ds.students:
            problem = f"unknown student {aid}"
        elif (aid, course) in seen:
            problem = f"duplicate row for {aid} {course}"
        seen.add((aid, course))
        rows.append({"row": int(i), "andrew_id": aid, "course": course, "section_key": key, "problem": problem,
                     # None = no locked column (re-import then leaves locks as they are)
                     "locked": _txt(row.get("locked")).lower() in ("true", "1", "yes", "y") if has_locked else None})
    return rows


def import_assignments(source, ds: Dataset) -> tuple[Schedule, list[str]]:
    """Read an exported (and possibly hand-edited) Assignments sheet back into a Schedule."""
    sch = Schedule()
    try:
        rows = import_rows(source, ds)
    except ValueError as exc:
        return sch, [str(exc)]
    problems = []
    for r in rows:
        if r["problem"]:
            problems.append(f"row {r['row']}: {r['problem']}")
            continue
        sch.assignments[(r["andrew_id"], r["course"])] = r["section_key"]
        if r["locked"]:
            sch.locked.add((r["andrew_id"], r["course"]))
    return sch, problems


CHEAT_START, CHEAT_END, CHEAT_STEP = 8 * 60, 21 * 60, 15
CHEAT_COLORS = ["DCE6F0", "F6E3C5", "D9EDE3", "EADCF0", "F3D9D9", "E4E9C8", "D6E9F2", "F0E0D0", "E8E1D5", "D5E3DE"]


def cheat_sheet_workbook(ds: Dataset, sch: Schedule, program: str | None = None,
                         stamp: list[str] | None = None) -> bytes:
    """Printable timetable: one sheet per mini, 15-minute rows 8:00-21:00, one merged block per meeting.

    Overlapping meetings go side by side (one column per lane). Full-semester sections are solid, mini-2
    sections hatched, so colour is never the only cue. `program` limits it to that program's core courses.
    """
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    core = set(ds.programs[program].core_courses) if program else None
    counts = sch.section_counts()
    mine: dict[str, int] = {}
    for (aid, _), key in sch.assignments.items():
        if program and ds.students[aid].program == program:
            mine[key] = mine.get(key, 0) + 1
    colors = {c: CHEAT_COLORS[i % len(CHEAT_COLORS)] for i, c in enumerate(sorted(ds.courses()))}
    wb = Workbook()
    wb.remove(wb.active)
    if stamp:
        cover = wb.create_sheet("Cover")
        for line in stamp:
            cover.append([line])
    n_rows = (CHEAT_END - CHEAT_START) // CHEAT_STEP
    for mini in ("1", "2"):
        ws = wb.create_sheet(f"Mini {mini}")
        ws.cell(1, 1, "Time").font = Font(bold=True)
        ws.column_dimensions["A"].width = 9
        for r in range(n_rows):
            ws.cell(r + 2, 1, fmt_time(CHEAT_START + r * CHEAT_STEP))
        col = 2
        for day in DAYS:
            blocks = sorted(  # (top row, bottom row, section key), rows 0-based from 8:00
                ((max(m.start, CHEAT_START) - CHEAT_START) // CHEAT_STEP,
                 min(math.ceil((m.end - CHEAT_START) / CHEAT_STEP), n_rows) - 1, sec.key)
                for sec in ds.sections.values() if mini in sec.minis() and (core is None or sec.course in core)
                for m in sec.times() if day in m.days and m.end > CHEAT_START and m.start < CHEAT_END
            )
            lanes: list[int] = []  # last row used per lane
            for top, bottom, key in blocks:
                lane = next((i for i, last in enumerate(lanes) if last < top), len(lanes))
                lanes[lane:lane + 1] = [bottom]
                sec = ds.sections[key]
                load = sec.enrolled + counts.get(key, 0)
                who = f"{mine.get(key, 0)} {program} / {load}" if program else f"{load} students"
                cell = ws.cell(top + 2, col + lane, f"{key}\n{sec.title}\n{sec.describe_times()}\n{who}")
                if bottom > top:
                    ws.merge_cells(start_row=top + 2, start_column=col + lane, end_row=bottom + 2, end_column=col + lane)
                cell.alignment = Alignment(wrap_text=True, vertical="top")
                cell.fill = (PatternFill("lightUp", fgColor="7F7F7F", bgColor=colors[sec.course]) if sec.mini == "2"
                             else PatternFill("solid", fgColor=colors[sec.course]))
            width = max(len(lanes), 1)
            ws.cell(1, col, DAY_NAMES[day]).font = Font(bold=True)
            if width > 1:
                ws.merge_cells(start_row=1, start_column=col, end_row=1, end_column=col + width - 1)
            for c in range(col, col + width):
                ws.column_dimensions[get_column_letter(c)].width = 18
            col += width
        ws.freeze_panes = "B2"
    _no_formulas(wb)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def student_grid(ds: Dataset, sch: Schedule, andrew_id: str) -> pd.DataFrame:
    """Day x time grid for one student (both minis), like the office's cheat sheets."""
    rows = []
    for course, key in sorted(sch.student_sections(andrew_id).items()):
        sec = ds.sections[key]
        for m in sec.times():
            for d in m.days:
                rows.append({"day": DAY_NAMES[d], "start": m.start, "end": m.end, "section": key,
                             "mini": {"1": "Mini 1", "2": "Mini 2", "F": "Full"}[sec.mini], "title": sec.title})
    return pd.DataFrame(rows)


# School Conflict Sheets palette (ARGB without alpha): overlapping sections share a fill.
_CONFLICT_PALETTE = [
    "FFFF0000",  # red
    "FFFFC000",  # orange
    "FFFFFF00",  # yellow
    "FF92D050",  # green
    "FF00B0F0",  # cyan
    "FFE49EDD",  # pink
    "FF7030A0",  # purple
    "FF00B050",  # dark green
    "FF0070C0",  # blue
    "FFC65911",  # brown
]


def _conflict_clusters(sections: list) -> dict[str, int]:
    """Union-find: sections that pairwise conflict share a color index. Isolated → no color."""
    keys = [s.key for s in sections]
    parent = {k: k for k in keys}

    def find(k: str) -> str:
        while parent[k] != k:
            parent[k] = parent[parent[k]]
            k = parent[k]
        return k

    def union(a: str, b: str) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    for i, a in enumerate(sections):
        for b in sections[i + 1 :]:
            if validator.clash(a, b):
                union(a.key, b.key)
    roots: dict[str, int] = {}
    out: dict[str, int] = {}
    for k in keys:
        members = [x for x in keys if find(x) == find(k)]
        if len(members) < 2:
            continue
        r = find(k)
        if r not in roots:
            roots[r] = len(roots)
        out[k] = roots[r]
    return out


def _sections_for_program_sheet(ds: Dataset, program: str) -> list:
    """Core-course sections for a program; if cores are empty, sections taken by that program's students."""
    prog = ds.programs.get(program)
    if prog and prog.core_courses:
        cores = set(prog.core_courses)
        return sorted((s for s in ds.sections.values() if s.course in cores), key=lambda s: s.key)
    # No core list: do not invent curriculum — leave the tab with headers only.
    return []


# The Cover of every regenerated Conflict Sheets workbook says what it is and is not (F09, #111).
CONFLICT_SHEETS_REGENERATED = ("Regenerated by the scheduler from this run. Tabs keep the office's Conflict Sheets names "
                               "where the files gave one (a program with no tab is named by its code); the office's "
                               "colours are not reproduced.")


def _main_meetings(meetings: list[Meeting]) -> list[Meeting]:
    """The office's Day column holds the main meeting: the one with the most class time per week (days x minutes), then
    the one on more days; a full tie keeps the order the office's files gave (QA F07: keep the source's lecture and
    review columns). So a one-day evening lecture stays ahead of a shorter, earlier review (round 8 code review: the
    earliest start used to win). The next one is the review; the rest are listed under "Also meets"."""
    return sorted(meetings, key=lambda m: (-(len(m.days) * (m.end - m.start)), -len(m.days)))  # sorted() is stable


def _meeting_text(m: Meeting) -> str:
    return f"{m.days} {fmt_time(m.start)}-{fmt_time(m.end)}"


def conflict_sheets_workbook(ds: Dataset, stamp: list[str] | None = None) -> bytes:
    """School-style Conflict Sheets: one tab per office tab name, rows colored when sections overlap.

    Columns match the office workbook (Course No … Review End Time) plus "Also meets". The Day columns hold the
    meeting on the most days (then the earliest start), the Review columns the next one, and any further meeting goes
    under "Also meets", whatever order the sections file listed them in. Does not invent sections. A tab is named by
    ``Program.sheet`` (the office's Conflict Sheets tab, #111) or by the program code when no file gave one; programs
    sharing a tab (AIM and AIM-16) share one worksheet holding the union of their core sections. The Cover carries the
    stamps (when any), says the workbook is regenerated and names any tab Excel made us rename (31 characters, no
    duplicates); the office's colours are not kept.
    """
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill
    from openpyxl.utils import get_column_letter

    wb = Workbook()
    wb.remove(wb.active)
    headers = [
        "Course No",
        "Section",
        "Course Title",
        "Units",
        "Day",
        "Begin Time",
        "End Time",
        "Review Day",
        "Review Begin Time",
        "Review End Time",
        "Also meets",
    ]
    programs = sorted(ds.programs.keys()) or sorted({s.program for s in ds.students.values()})
    cover = wb.create_sheet("Cover", 0)
    # Tab -> its programs, in order of the first member's code (the office's own tab order is not carried).
    # Keyed by (name, from the office): a code-named program never joins an office tab that happens to share its name.
    tabs: dict[tuple[str, bool], list[str]] = {}
    for program in programs:
        prog = ds.programs.get(program)
        sheet = prog.sheet if prog else ""
        tabs.setdefault((sheet or program, bool(sheet)), []).append(program)
    used: set[str] = {"cover"}  # Excel's sheet names are case-insensitive; the Cover is taken
    renamed: list[str] = []

    for (tab, _), members in tabs.items():
        secs = sorted({s.key: s for p in members for s in _sections_for_program_sheet(ds, p)}.values(),
                      key=lambda s: s.key)
        clusters = _conflict_clusters(secs)
        name = _safe_sheet(tab) or "Program"
        n = 2
        # two tab names alike after _safe_sheet (the 31-character cut or a replaced character), case aside, or a
        # code-named program whose code is another program's office tab
        while name.casefold() in used:
            name = f"{(_safe_sheet(tab) or 'Program')[:31 - len(f' {n}')]} {n}"
            n += 1
        used.add(name.casefold())
        if name != tab:
            renamed.append(f"{tab!r} written as {name!r}")
        ws = wb.create_sheet(name)
        # School layout starts headers in column B (column A holds occasional OR-group labels).
        for col, h in enumerate(headers, 2):
            ws.cell(1, col, h).font = Font(bold=True)
        for r, sec in enumerate(secs, 2):
            meetings = _main_meetings(sec.times())
            primary = meetings[0] if meetings else None
            review = meetings[1] if len(meetings) > 1 else None
            values = [
                sec.course,
                sec.section,
                sec.title,
                sec.units,
                primary.days if primary else "",
                fmt_time(primary.start) if primary else "",
                fmt_time(primary.end) if primary else "",
                review.days if review else "",
                fmt_time(review.start) if review else "",
                fmt_time(review.end) if review else "",
                "; ".join(_meeting_text(m) for m in meetings[2:]),
            ]
            fill = None
            if sec.key in clusters:
                fill = PatternFill("solid", fgColor=_CONFLICT_PALETTE[clusters[sec.key] % len(_CONFLICT_PALETTE)])
            for col, val in enumerate(values, 2):
                cell = ws.cell(r, col, val)
                if fill and col <= 8:
                    cell.fill = fill
        ws.freeze_panes = "B2"
        ws.column_dimensions["A"].width = 10
        for col in range(2, 12):
            ws.column_dimensions[get_column_letter(col)].width = 16
        ws.column_dimensions[get_column_letter(12)].width = 30
    lines = [*(stamp or []), CONFLICT_SHEETS_REGENERATED]
    if renamed:
        lines.append("Tabs renamed for Excel (31 characters, no two alike): " + "; ".join(renamed))
    for i, line in enumerate(lines, 1):
        cover.cell(i, 1, line)
    cover.column_dimensions["A"].width = 60
    _no_formulas(wb)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def export_bundle(ds: Dataset, sch: Schedule, folder: str | Path, settings: Settings | None = None) -> list[Path]:
    """Write every export to `folder` and also zip them. Returns written paths."""
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    written = []

    def put(name: str, data: bytes | str):
        p = folder / name
        p.write_bytes(data if isinstance(data, bytes) else data.encode())
        written.append(p)

    put("schedule.xlsx", schedule_workbook(ds, sch, settings))
    put("assignments.xlsx", assignments_workbook(ds, sch))
    put("s3_rosters.xlsx", s3_rosters_workbook(ds, sch))
    put("conflict_sheets.xlsx", conflict_sheets_workbook(ds))
    for program in sorted({s.program for s in ds.students.values()}):
        put(f"advisor_{program}.xlsx", program_workbook(ds, sch, program, settings))
    zpath = folder / "all_exports.zip"
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as zf:
        for p in written:
            zf.write(p, p.name)
    written.append(zpath)
    return written
