"""Parse Erin’s four school workbooks (Drive format reference, Oct 2026).

Master sheet  — tab ``courses`` (combined ``NNNNN S`` keys, enrollment, building+room)
                + ``Students`` (Andrew ID, Last+First or a single Name column, track, course columns)
                + ``NNNNN exemptions`` tabs (read_exemption_cell: an exempt word, a course number or a section;
                  any other cell, and two tabs that disagree, is asked on Upload)
Conflict Sheets — 11 program tabs; col A is OR only when it looks like ``90819 OR``;
                  other col-A / col-D notes are kept as soft constraints
Curriculum map — merged column-A blocks are program boundaries (never ``(0 units)`` seminar rows)
Room capacity  — ``Room Number`` + ``Capacity`` (NBSP-tolerant); joined via Building Id + Room Number

Names are required on Students and kept (Name column, or First + Last).
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path

import pandas as pd

from .ingest import ImportReport, normalize_andrew_id, normalize_course, swap_last_first
from .models import COURSE_MARK, PlacementGroup, SoftConstraint
from .program_aliases import (
    CONFIDENCE_EXACT,
    alias_program,
    alias_programs,
    collapse_ws,
    guess_program_map_detailed,
    known_alias,
    map_track_to_program,
    related_programs,
)
from .rooms import duplicate_room_warnings, normalize_room, section_limit
from .timeparse import mini_note, mini_of, parse_days, parse_time
from .xlsx import WorkbookTooLarge, check_workbook, sheet_visibility, workbook_rows

SCHOOL_FILE_LABELS = {
    "conflict_sheets": "Conflict Sheets",
    "curriculum_map": "Curriculum map",
    "room_capacity": "Room capacity",
    "master_sheet": "Master sheet",
}

COURSE_IN_TEXT = re.compile(r"(\d{2})\s*-?\s*(\d{3})")
# a course number in a tab name: not glued to another letter or digit on either side ("F26 90711" names 90-711)
TAB_COURSE = re.compile(r"(?<![0-9A-Za-z])(\d{2})\s*-?\s*(\d{3})(?!\d)")
# #112: a core-unit target written as its own line in a Curriculum map program block ("Core units: 48", "Required
# units 48"). A line that says only "units" ("Total units: 60", "Units: 48", "60 units") is ambiguous (total or core,
# elective buffer in or out), so it is warned about and never read; a per-course units column is never summed.
UNIT_TARGET_MAX = 400  # mirrors the app's check (src/lib/units.ts UNIT_TARGET_MAX)
CORE_UNITS_LINE = re.compile(r"^(?:core|required)\s+units?\s*[:=\-\u2013]?\s*(\d+)\s*(?:units?)?$", re.I)
UNITS_LINE = re.compile(r"^(?:[a-z]+\s+)?units?\s*[:=\-\u2013]?\s*\d+\s*(?:units?)?$|^\d+\s+units?$", re.I)
COURSE_SECTION_KEY = re.compile(r"^\s*(\d{2})\s*-?\s*(\d{3})\s+([A-Za-z][A-Za-z0-9]*)\s*$")
OR_LABEL = re.compile(r"^\s*(\d{2})\s*-?\s*(\d{3})\s+OR\s*$", re.I)
EXEMPT_TAB = re.compile(r"^\s*(\d{2})\s*-?\s*(\d{3})\s+exemptions?\s*$", re.I)
TBA_TOKENS = frozenset({"TBA", "TBD", "N/A", "NA", "NONE", "N A"})
# 2026-11-05: a TBA offering is kept as a section with no meeting time (ingest.load_sections reads this Day value), not
# dropped: dropping it threw away its placements and reported "no sections offered" for a course that is offered
TBA_DAYS = "TBA"
TBA_KEPT = "kept with no meeting time (placeable; never a time conflict; listed as TBA)"
TIME_DISAGREES = "the Master sheet and the Conflict Sheets disagree on the time"
# Term words a file can carry: "Fall 2026" / "Spring 2027", or the short "F26" / "S27" of curriculum banners.
TERM_HINT = re.compile(r"\b(Fall|Spring|Summer)\s*(20\d\d)\b|\b([FS])(\d\d)\b", re.I)
_SHORT_SEASON = {"F": "Fall", "S": "Spring"}


def term_hints_in(text) -> list[str]:
    """Term words in a cell, a header or a file name, as "Fall 2026" (the short "F26" form is expanded), in order,
    each once. Nothing is inferred: no hint when the text names no term."""
    out: list[str] = []
    for m in TERM_HINT.finditer(str(text or "").replace("\xa0", " ")):
        hint = f"{m.group(1).title()} {m.group(2)}" if m.group(1) else f"{_SHORT_SEASON[m.group(3).upper()]} 20{m.group(4)}"
        if hint not in out:
            out.append(hint)
    return out


# File names carry the term in more shapes than cells do: "Master_Spring2025", "SP25 Master", "FA25", "Fall25",
# "Spring 25", "2025 Spring", "MasterSheet-Spring2025". Years 2020-2039 only, so a room number or a course number
# ("HBH 1002", "95-703") is never read as a year.
_NAME_YEAR = r"(20[2-3]\d|[2-3]\d)(?!\d)"
_NAME_SEASON_WORD = re.compile(r"(?<![A-Za-z])(fall|autumn|spring|summer|aut|spr|sum)\s*'?\s*" + _NAME_YEAR, re.I)
_NAME_SHORT_CODE = re.compile(r"(?<![A-Za-z])(FA|SP|SU|F|S|M)\s?'?" + _NAME_YEAR)  # capitals only: M is summer
_NAME_SHORT_CODE_ANY_CASE = re.compile(r"(?<![A-Za-z])(fa|sp|su)\s?'?" + _NAME_YEAR, re.I)
# lowercase "f26" / "s25" as the cell reader reads them, touching the year and standing alone ("master_f26_v2"), so a
# section or room ("s01", "rooms 25") is no term; m stays capitals only
_NAME_SHORT_CODE_FS_LOWER = re.compile(r"(?<![A-Za-z0-9])([fs])'?(20[2-3]\d|[2-3]\d)(?![A-Za-z0-9])")
_NAME_YEAR_FIRST = re.compile(r"(?<!\d)(20[2-3]\d)\s*(fall|autumn|spring|summer)(?![A-Za-z])", re.I)
_NAME_SEASON = {"fall": "Fall", "autumn": "Fall", "aut": "Fall", "fa": "Fall", "f": "Fall",
                "spring": "Spring", "spr": "Spring", "sp": "Spring", "s": "Spring",
                "summer": "Summer", "sum": "Summer", "su": "Summer", "m": "Summer"}


def term_hints_in_name(name) -> list[str]:
    """Term words in a file name, as "Spring 2025", in the order they appear, each once. The name is read without
    its folder and its .xlsx / .csv ending; a lower-to-upper join is split ("MasterSP25" -> "Master SP25") and
    _ - . , ( ) [ ] + count as spaces. Nothing is inferred: a year with no season ("Master sheet 2026") is no hint."""
    base = Path(str(name or "").replace("\\", "/")).name
    stem = re.sub(r"\.(xlsx|xlsm|xls|csv)$", "", base, flags=re.I).replace("\xa0", " ")
    text = re.sub(r"[_\-.,()\[\]+]", " ", re.sub(r"(?<=[a-z])(?=[A-Z])", " ", stem))
    found: list[tuple[int, str]] = []
    years_taken: list[tuple[int, int]] = []  # where each season-first match's year sits
    for pattern in (_NAME_SEASON_WORD, _NAME_SHORT_CODE, _NAME_SHORT_CODE_ANY_CASE, _NAME_SHORT_CODE_FS_LOWER):
        for m in pattern.finditer(text):
            year = m.group(2) if len(m.group(2)) == 4 else f"20{m.group(2)}"
            found.append((m.start(), f"{_NAME_SEASON[m.group(1).lower()]} {year}"))
            years_taken.append(m.span(2))
    for m in _NAME_YEAR_FIRST.finditer(text):
        # "Fall 2026 - Spring 2027": 2026 is Fall's year, not a "2026 Spring" of its own
        if any(start <= m.start(1) < end for start, end in years_taken):
            continue
        found.append((m.start(), f"{_NAME_SEASON[m.group(2).lower()]} {m.group(1)}"))
    out: list[str] = []
    for _, hint in sorted(found):
        if hint not in out:
            out.append(hint)
    return out

# Tabs only the Master sheet has: its courses and Students tabs (named as parse_master_* look for them first) and the
# NNNNN exemptions tabs. A Conflict Sheets or Room capacity workbook has none of them.
MASTER_TAB_NAMES = frozenset({"courses", "course", "students", "student"})


def _master_tabs(names) -> list[str]:
    """The tabs in ``names`` that only the Master sheet has (courses, Students, ``NNNNN exemptions``), in order."""
    return [n for n in names if str(n).strip().lower() in MASTER_TAB_NAMES or EXEMPT_TAB.match(str(n).strip())]


def _looks_like_master(names) -> bool:
    """Two of the Master sheet's kinds of tab (courses, Students, exemptions): the workbook is a Master sheet."""
    kinds = {"exempt" if EXEMPT_TAB.match(str(n).strip()) else str(n).strip().lower().rstrip("s")
             for n in _master_tabs(names)}
    return len(kinds) >= 2


HEADERS = (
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
)


@dataclass
class UnresolvedChoice:
    program: str
    label: str
    courses: list[str]
    row: int = 0  # 1-based row on the Curriculum map sheet (header = 1)
    sheet: str = ""
    # 2026-11-05 (the owner's upload lifecycle rule; Codex review of PR #131): True for a choice the term keeps on
    # file from an earlier Curriculum map (load_school_bundle ``choices_on_file``), carried when no map is in the slot
    on_file: bool = False


# The source label of a choice carried from the term's Curriculum map on file (build_choice_items); the browser's
# choices.ts CURRICULUM_ON_FILE is the same text.
CURRICULUM_ON_FILE = "Curriculum map on file"


@dataclass
class OrGroup:
    sheet: str
    label: str
    members: list[str]  # section keys
    rows: list[int] = field(default_factory=list)  # 1-based Conflict Sheets rows of the members


@dataclass
class SchoolBundle:
    sections: pd.DataFrame = field(default_factory=pd.DataFrame)
    programs: pd.DataFrame = field(default_factory=pd.DataFrame)
    students: pd.DataFrame = field(default_factory=pd.DataFrame)
    exemptions: pd.DataFrame = field(default_factory=pd.DataFrame)
    unresolved_choices: list[UnresolvedChoice] = field(default_factory=list)
    or_groups: list[OrGroup] = field(default_factory=list)
    rooms: pd.DataFrame = field(default_factory=pd.DataFrame)
    placements: dict[str, dict[str, str]] = field(default_factory=dict)
    placement_groups: list[PlacementGroup] = field(default_factory=list)
    soft_constraints: list[SoftConstraint] = field(default_factory=list)
    # #112: program -> core_unit_target from the Curriculum map's "Core units: N" lines; the program_settings slot CSV.
    unit_targets: pd.DataFrame = field(default_factory=pd.DataFrame)
    choice_items: list[dict] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    unknown_tracks: list[str] = field(default_factory=list)
    guessed_tracks: list[str] = field(default_factory=list)
    program_map: dict[str, str] = field(default_factory=dict)
    warning_groups: list[dict] = field(default_factory=list)
    students_by_program: dict[str, int] = field(default_factory=dict)
    # The schedule the Students tab already holds: the section cell of every (student, course), first cell kept.
    # Rows naming a section that is not on the courses tab stay in (the re-import step rejects them, nothing is invented).
    schedule_rows: list[tuple[str, str, str]] = field(default_factory=list)  # (andrew_id, course, section_key)
    schedule_unknown: list[str] = field(default_factory=list)  # sorted distinct section keys not on the courses tab
    schedule_duplicates: int = 0  # later cells for a (student, course) that already had one
    # Round 8: how sure the mapping is per raw code ("exact" / "guessed" / "unknown"), the visible and hidden tabs per
    # workbook (slot key -> names), term words seen in the files, and the section keys the sheets list as TBA.
    program_map_confidence: dict[str, str] = field(default_factory=dict)
    tabs_found: dict[str, list[str]] = field(default_factory=dict)
    hidden_tabs: dict[str, list[str]] = field(default_factory=dict)
    term_hints: list[dict] = field(default_factory=list)  # {"source": "Curriculum map", "text": "Fall 2026"}
    tba_sections: list[str] = field(default_factory=list)
    # Round 10 (K2): the rooms whose capacity saved in the app differs from the files' seats (apply_room_caps).
    room_drift: list[dict] = field(default_factory=list)
    # 2026-11-05 (the owner's upload lifecycle rule): where ``rooms`` came from: "workbook" (the Room capacity slot),
    # "on_file" (the workspace's rooms on file sent as ``room_sheet``, no workbook in the slot), "" (neither).
    rooms_source: str = ""
    # 2026-11-20 (the build plan, 3.1 and 5.1): the exemptions cells the build does not use until Erin answers on
    # Upload: one per student and requirement with an unreadable cell, or two tabs that disagree (merge_sheet_cells)
    sheet_questions: list[dict] = field(default_factory=list)
    # 2026-11-20 (the build plan 4): the students' preferences the build may use (andrew id -> values), a note per row
    # read (preferences.check_preferences; Upload shows them, never stored), the tabs read and the tabs not read
    preferences: dict[str, list[str]] = field(default_factory=dict)
    preference_notes: list[dict] = field(default_factory=list)
    preference_tabs: list[str] = field(default_factory=list)
    preference_tabs_not_read: list[dict] = field(default_factory=list)
    report: ImportReport = field(default_factory=ImportReport)

    def response_extras(self) -> dict:
        """Extra keys op_school_bundle adds to its answer (round 8): the mapping confidence per program code, the tabs
        found and hidden per workbook, term words seen in the files, TBA sections; round 10 (K2): the rooms whose saved
        capacity differs from the files (``room_drift``, Upload's notice); 2026-11-05: ``rooms_source``."""
        return {
            "program_map_confidence": dict(self.program_map_confidence),
            "tabs_found": {k: list(v) for k, v in self.tabs_found.items()},
            "hidden_tabs": {k: list(v) for k, v in self.hidden_tabs.items()},
            "term_hints": [dict(h) for h in self.term_hints],
            "tba_sections": list(self.tba_sections),
            "room_drift": [dict(d) for d in self.room_drift],
            "rooms_source": self.rooms_source,
            # the cells' text goes only here, for Upload to show; never in a warning, never stored by the server
            "sheet_questions": [dict(q) for q in self.sheet_questions],
            # 2026-11-20: the warning lines about one section's inventory (TBA, -1 units, a room not on the sheet, no
            # meeting time), each with the section or room it is about; Upload folds those about classes no program
            # uses (src/lib/warning-fold.ts). Every other line is never in this list and always shows.
            "inventory": [dict(m) for m in self.report.inventory],
            # 2026-11-20 (the build plan 4): the preferences read, and why each row that is not used is not used
            "preferences": {aid: list(v) for aid, v in self.preferences.items()},
            "preference_notes": [dict(n) for n in self.preference_notes],
            "preference_tabs": list(self.preference_tabs),
            "preference_tabs_not_read": [dict(t) for t in self.preference_tabs_not_read],
        }

    def summary(self) -> dict:
        distinct = 0
        if not self.sections.empty and {"course", "section"} <= set(self.sections.columns):
            distinct = int(self.sections.groupby(["course", "section"], dropna=False).ngroups)
        return {
            "sections": int(len(self.sections)),
            "distinct_sections": distinct,
            "program_core_rows": int(len(self.programs)),
            "students": int(len(self.students)),
            "exemptions": int(len(self.exemptions)),
            "unresolved_choices": len(self.unresolved_choices),
            "or_groups": len(self.or_groups),
            "choice_items": len(self.choice_items),  # one per program and set of alternatives, both files merged
            "rooms": int(len(self.rooms)),
            "placements": sum(len(v) for v in self.placements.values()),
            "soft_constraints": len(self.soft_constraints),
            "unknown_tracks": list(self.unknown_tracks),
            "students_by_program": dict(self.students_by_program),
            "schedule_rows": len(self.schedule_rows),
            "sheet_questions_unreadable": sum(q["kind"] == "unreadable" for q in self.sheet_questions),
            "sheet_questions_disagree": sum(q["kind"] == "disagree" for q in self.sheet_questions),
            "preferences": sum(len(v) for v in self.preferences.values()),
            "preferences_not_used": sum(n["why"] not in ("used", "if_moved") for n in self.preference_notes),
            "errors": list(self.report.errors),
            "warnings": list(self.report.warnings),
            "warning_groups": list(self.warning_groups),
        }


# The half of the semester from the section letter's trailing digit (A1 / A3 / B3 -> "1", A2 / A4 / H2 -> "2"), the
# full semester ("F", never Friday) without one; a Session / Mini cell is read only when the letter has no digit.
# 2026-11-05 (the owner's rule): A3 / A4 are the office's spring-mini letters and sit in different halves, so two of
# them at one clock time never clash. One rule for the workbook path (here) and the CSV path (ingest.load_sections);
# the warning for a cell that was not used is timeparse.mini_note, shared the same way.
# This name is the tests' (test_mini_rule, test_minis_and_alternates) for the same function.
_mini_from_section = mini_of


def _blank(val) -> bool:
    if val is None:
        return True
    if isinstance(val, float) and pd.isna(val):
        return True
    return collapse_ws(str(val)) == ""


def _clean(val) -> str:
    return collapse_ws(val)


def _at(row, idx: int | None):
    """The cell at ``idx`` or None when the column was not found or the row is shorter."""
    if idx is None or row is None or idx >= len(row):
        return None
    return row[idx]


def _compose_student_name(row, has_split: bool, has_full: bool, c_last, c_first, c_full) -> str:
    """Prefer the single Name column ("Doe, Jane" becomes "Jane Doe"); otherwise First + Last as uploaded."""
    if has_full:
        full = "" if _blank(row[c_full] if len(row) > c_full else None) else _clean(row[c_full])
        if full:
            return swap_last_first(full)
    last = first = ""
    if has_split:
        last = "" if _blank(row[c_last] if len(row) > c_last else None) else _clean(row[c_last])
        first = "" if _blank(row[c_first] if len(row) > c_first else None) else _clean(row[c_first])
    return " ".join(p for p in (first, last) if p)


def _is_tba(val) -> bool:
    return _clean(val).upper() in TBA_TOKENS


def _meeting_sig(rec: dict) -> tuple:
    """(course, section, parsed days, parsed start) so a time cell and the text "12:30PM" are the same meeting.
    A value that does not parse keeps its text, so nothing is merged by accident."""
    days = str(rec.get("days") or "").replace("\xa0", " ").strip()
    start = rec.get("start")
    try:
        days_key = parse_days(days) if days else ""
    except ValueError:
        days_key = days.upper()
    try:
        start_key: int | str = -1 if _blank(start) else parse_time(start)
    except (ValueError, TypeError):
        start_key = str(start)
    return (rec.get("course"), rec.get("section"), days_key, start_key)


def _fmt_meeting(days_key, start_key) -> str:
    from .timeparse import fmt_time

    when = fmt_time(start_key) if isinstance(start_key, int) and start_key >= 0 else str(start_key)
    return f"{days_key} {when}".strip()


def _as_int(val, default: int = 0) -> int:
    if _blank(val):
        return default
    raw = str(val).replace("\xa0", " ")
    raw = re.sub(r"[^\d.\-]", "", raw)
    if not raw or raw in {".", "-", "-."}:
        return default
    return int(float(raw))


def _units(val, mini: str) -> int:
    """``-1`` is a variable-unit SDW code — treat as 0, do not invent 6/12."""
    if _blank(val):
        return 6 if mini in ("1", "2") else 12
    n = int(float(str(val).replace("\xa0", "").strip() or 0))
    if n < 0:
        return 0
    return n


def parse_course_section_key(val) -> tuple[str, str] | None:
    """``90401 A1`` / ``95-703 C`` / ``10601 A`` → (``90-401``, ``A1``)."""
    if _blank(val):
        return None
    text = _clean(val)
    m = COURSE_SECTION_KEY.match(text)
    if not m:
        return None
    return f"{m.group(1)}-{m.group(2)}", m.group(3).upper()


def header_course_number(h) -> str | None:
    """Course number from a Students header, including ``0 units\\n93847\\nSeminar`` and float ``95762.0``."""
    if isinstance(h, bool):
        return None
    if isinstance(h, (int, float)) and not pd.isna(h):
        digits = str(int(h))
        if len(digits) == 5:
            return f"{digits[:2]}-{digits[2:]}"
    text = str(h or "").replace("\xa0", " ")
    for line in [text, *text.splitlines()]:
        m = re.search(r"(?:^|\D)(\d{2})-?(\d{3})(?=\D|$)", line.replace("\n", " "))
        if m:
            return f"{m.group(1)}-{m.group(2)}"
    return None


def header_short_name(h) -> str:
    """The office's short name for a course in a Students header: what follows the course number ("94700\\nODI" ->
    "ODI", "90812\\nIntro\\nPython" -> "Intro Python", "0 units\\n93840\\nEIM\\nSeminar" -> "EIM Seminar"); "" when
    the header is only the number. One line, at most 40 characters. Ask reads it as the course's nickname."""
    if isinstance(h, bool) or isinstance(h, (int, float)):
        return ""
    text = str(h or "").replace("\xa0", " ")
    text = re.sub(r"\b0\s*units?\b", " ", text, flags=re.I)
    text = re.sub(r"(?:^|(?<=\D))\d{2}-?\d{3}(?=\D|$)", " ", text, count=1)
    text = re.sub(r"\(\s*\d+\s*\)", " ", text)  # "(6)": the units, not a name
    text = re.sub(r"\s*/\s*", "/", re.sub(r"\s+", " ", text)).strip(" -:/")
    short = text[:40].strip()
    # a generic course word alone ("Seminar" for 93-847, beside "PPM Seminar", "ISM Seminar"…) names no one course
    return "" if short.lower() in GENERIC_SHORT_NAMES else short


GENERIC_SHORT_NAMES = {"seminar", "lab", "course", "class", "section", "recitation", "workshop", "project", "capstone",
                       "practicum", "intro", "elective", "studio"}


def _norm_header(h) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(h or "").replace("\xa0", " ").lower()).strip()


def _header_idx(header: list, *needles: str, exact: bool = False) -> int | None:
    norms = [_norm_header(h) for h in header]
    for needle in needles:
        for i, n in enumerate(norms):
            if n == needle:
                return i
    if exact:
        return None
    for needle in needles:
        for i, n in enumerate(norms):
            if needle in n.split() or n.startswith(needle) or n.endswith(needle):
                return i
    return None


def _find_sheet(names: list[str], *needles: str) -> str | None:
    lowered = [(s, s.strip().lower()) for s in names]
    for s, n in lowered:
        if n in needles:
            return s
    for s, n in lowered:
        if any(x in n for x in needles):
            return s
    return None


# ---------- the exemptions cell reader (one grammar for the Students tab and every exemptions or placement tab) ----------
# 2026-11-20 (the owner's build plan, 3.1): an exemption and a placement are different. A cell that starts with an exempt
# word means exempt from that cell's requirement; a course number or a section key places the student; everything else
# (two courses, "see note", "pending", a question mark, a blank cell on a row that names the student) is asked on Upload.
# "exempt from 90-711" is an exemption, never a placement into 90-711. The TypeScript twin is src/lib/exempt-cell.ts
# readCell; tests/fixtures/exemption_cell_vectors.json holds the cases both must read the same way.
EXEMPT_WORDS = ("EXEMPT", "EXEMPTED", "WAIVED", "WAIVER")
# words after an exempt word that make the cell a question: it may not be a plain exemption
HOLD_WORDS = frozenset({
    "pending", "see", "note", "notes", "tbd", "tba", "maybe", "unless", "if", "not", "no", "or", "check", "ask",
    "waiting", "until", "placed", "place", "take", "takes", "taking", "instead", "into",
    "denied", "rejected", "revoked", "withdrawn", "expired", "requested", "awaiting", "unapproved",
    # 2026-11-25 review: more words that say the exemption is not (or not yet) in effect
    "declined", "refused", "cancelled", "canceled", "rescinded", "reversed", "void", "voided", "lapsed", "submitted",
    "under", "progress", "outstanding",
})


def _hidden_or_foreign(text: str) -> bool:
    """2026-11-25 review: an invisible character (a soft hyphen, a zero-width space, a byte-order mark: category Cf) can
    split a hold word in two, and a letter of another script can stand in for a Latin one ("p\u0435nding" with a
    Cyrillic e), so HOLD_WORDS never sees the word. An exempt cell with either is asked (exempt-cell.ts readCell)."""
    return any(unicodedata.category(c) == "Cf" or (c.isalpha() and not c.isascii()) for c in text)
# ASCII digits only ([0-9], as the TypeScript twin reads \d). The reader NFKC-normalizes the cell first, so a
# full-width "９０７１１" reads as 90711 in both readers
CELL_COURSE = re.compile(r"(?<![0-9])([0-9]{2})\s*-?\s*([0-9]{3})(?![0-9])")
_WHOLE_COURSE = re.compile(r"^([0-9]{2})\s*-?\s*([0-9]{3})$")
_CELL_SECTION_KEY = re.compile(r"^\s*([0-9]{2})\s*-?\s*([0-9]{3})\s+([A-Za-z][A-Za-z0-9]*)\s*$")
# a dash pasted from Word or email (en dash, minus sign, ...) reads as "-", so "90\u2013711" is 90-711
CELL_DASHES = re.compile("[\u2010-\u2015\u2212\ufe63\uff0d]")
_SECTION_LIKE = re.compile(r"^[A-Za-z]\d*$")
CELL_TEXT_MAX = 60  # characters of a cell's text the convert answer carries (Upload shows it; never stored or warned)


@dataclass(frozen=True)
class CellRead:
    """How one exemptions cell reads. ``kind``: "blank", "exempt", "placement" or "unreadable". ``course``: the
    course the cell exempts or places into; ``section``: a placement's letter; ``named``: the course(s) an exempt or
    unreadable cell names (comma-joined when two); ``why``: why a cell is unreadable (question, words, section_like,
    two_courses, other_course, no_course, blank)."""

    kind: str
    course: str = ""
    section: str = ""
    named: str = ""
    why: str = ""


def _shares_set(a: str, b: str, sets) -> bool:
    return any(a in s and b in s for s in sets)


def read_exemption_cell(value, cell_course: str | None, sets=()) -> CellRead:
    """One exemptions cell, read against its column's (or tab's) course ``cell_course`` (None: a tab named for no
    course) and this term's either-or sets ``sets`` (each a list of courses). The grammar, in order:

    1. blank: blank.
    2. a question mark anywhere: unreadable (question).
    3. the first word is Exempt, Exempted, Waived or Waiver (any case, trailing words allowed): unreadable (words) when
       a later word is a HOLD_WORDS word, (section_like) when a later token is a lone letter or a letter and digits,
       (two_courses) when two or more course numbers are named. Else exempt, when the one course named is none or the
       cell's course (exempt from the cell's course), or shares a set with it (exempt from the course named; review,
       2026-11-21); with no cell course, exempt from the course named (unreadable no_course when none is). Any other
       course named: unreadable (other_course).
    4. the whole cell is a section key ("90711 A", "95-703 C1"): a placement into that course and letter.
    5. the whole cell is a course number ("90711", "90-711"): a placement into that course.
    6. two or more course numbers: unreadable (two_courses); anything else: unreadable (words)."""
    if _blank(value):
        return CellRead("blank")
    text = CELL_DASHES.sub("-", unicodedata.normalize("NFKC", _clean(value)))
    core = text.rstrip(".,;:! ").strip()
    if "?" in text:
        return CellRead("unreadable", why="question")
    named = list(dict.fromkeys(f"{a}-{b}" for a, b in CELL_COURSE.findall(core)))
    words = re.findall(r"[A-Za-z0-9]+", CELL_COURSE.sub(" ", core))
    if words and words[0].upper() in EXEMPT_WORDS:
        later = words[1:]
        if _hidden_or_foreign(text) or any(w.lower() in HOLD_WORDS for w in later):
            return CellRead("unreadable", named=", ".join(named), why="words")
        if any(_SECTION_LIKE.match(w) and not w.isdigit() for w in later):
            return CellRead("unreadable", named=", ".join(named), why="section_like")
        if len(named) >= 2:
            return CellRead("unreadable", named=", ".join(named), why="two_courses")
        one = named[0] if named else ""
        if cell_course:
            if not one or one == cell_course or _shares_set(one, cell_course, sets):
                # review (2026-11-21): the course the cell names is the course the student is exempt FROM (the owner:
                # read whatever course number is given). "Exempt from 90-707" on the 90711 tab is an exemption from
                # 90-707, which the saved answer for the cell then applies; before, it was filed under 90-711
                return CellRead("exempt", course=one or cell_course, named=one)
            return CellRead("unreadable", named=one, why="other_course")
        if one:
            return CellRead("exempt", course=one, named=one)
        return CellRead("unreadable", why="no_course")
    key = _CELL_SECTION_KEY.match(core)
    if key:
        return CellRead("placement", course=f"{key.group(1)}-{key.group(2)}", section=key.group(3).upper())
    whole = _WHOLE_COURSE.match(core)
    if whole:
        return CellRead("placement", course=f"{whole.group(1)}-{whole.group(2)}")
    if len(named) >= 2:
        return CellRead("unreadable", named=", ".join(named), why="two_courses")
    return CellRead("unreadable", named=", ".join(named), why="words")


def _course_in_cell(val) -> str | None:
    """The course a cell names, read loosely (an exempt word alone, a section key, or the first course number in
    the text): only for the 0-unit and seminar columns, whose cells add the course to the program's cores (unchanged
    since before the cell reader, so no program's cores move)."""
    if _blank(val):
        return None
    text = _clean(val)
    if text.upper() in EXEMPT_WORDS:
        return "EXEMPT"
    parsed = parse_course_section_key(text)
    if parsed:
        return parsed[0]
    m = COURSE_IN_TEXT.search(text.replace(" ", ""))
    return f"{m.group(1)}-{m.group(2)}" if m else None


@dataclass(frozen=True)
class SheetCell:
    """One exemptions cell as the convert read it: the student, the tab ("Students" for the Students tab), the row,
    the column's or tab's course ("" for a tab named for no course), the reading and the cell's text (at most
    CELL_TEXT_MAX characters; it goes in the convert answer only, never in a warning or the dataset)."""

    andrew_id: str
    sheet: str
    row: int
    course: str
    read: CellRead
    text: str = ""


def _record_placement(placements: dict[str, dict[str, str]], aid: str, column: str, value: str, report: ImportReport,
                      where: str) -> None:
    """One Master cell, kept against its column's course (COURSE_MARK): "EXEMPT", the course, or a replacement. 2026-11-05:
    which choice group it settles is decided per student program from this term's groups (Dataset.group_state), never
    from a built-in list, so a new OR group or exemption tab needs no code change."""
    key = f"{COURSE_MARK}{column}"
    prev = placements.setdefault(aid, {}).get(key)
    if prev and prev != value:
        report.warnings.append(f"{where}: {aid} already has {prev} for {column}; kept first")
        return
    placements[aid][key] = value


def room_number_text(val) -> str:
    """``1002.0`` → ``1002``; ``A301`` / ``TBA`` stay as text."""
    if _blank(val):
        return ""
    if isinstance(val, bool):
        return ""
    if isinstance(val, float) and val.is_integer():
        return str(int(val))
    if isinstance(val, int):
        return str(val)
    text = _clean(val)
    if re.fullmatch(r"\d+\.0+", text):
        return str(int(float(text)))
    if re.fullmatch(r"\d+", text):
        return str(int(text))
    return text


def join_building_room(building, number) -> str:
    b = _clean(building).upper()
    n = room_number_text(number)
    if not b or b in TBA_TOKENS:
        return n
    if not n or n.upper() in TBA_TOKENS:
        return b
    return f"{b} {n}"


def _book(source) -> dict[str, list[list]]:
    """A workbook's visible tabs (``workbook_rows``), or ``source`` itself when it is that dict already. Round 2 audit
    (F), 2026-10-31: load_school_bundle reads the Master sheet once and hands the rows to its three parsers, which each
    read the whole file before (three dense builds of every tab per convert)."""
    return source if isinstance(source, dict) else workbook_rows(source)


def _merged_values(ws) -> dict[tuple[int, int], object]:
    """Map every cell in a merge to the top-left value (program banners live in col A)."""
    lookup: dict[tuple[int, int], object] = {}
    for rng in ws.merged_cells.ranges:
        tl = ws.cell(rng.min_row, rng.min_col).value
        for r in range(rng.min_row, rng.max_row + 1):
            for c in range(rng.min_col, rng.max_col + 1):
                lookup[(r, c)] = tl
    return lookup


def _is_or_label(label: str) -> bool:
    return bool(OR_LABEL.match(_clean(label)))


def parse_avoid_if(text: str, program: str = "") -> SoftConstraint | None:
    """``try not to register for 94700 B1 or H2 if they are registered for 90707A or 90711 B``."""
    raw = _clean(text)
    if not re.search(r"\btry not\b|\bavoid\b|\bdo not\b", raw, re.I):
        return None
    if not re.search(r"\bif\b", raw, re.I):
        return None
    left, right = re.split(r"\bif\b", raw, maxsplit=1, flags=re.I)

    def keys(chunk: str) -> list[str]:
        out: list[str] = []
        for m in re.finditer(r"(\d{2})\s*-?\s*(\d{3})\s*([A-Za-z][A-Za-z0-9]*)?", chunk):
            course = f"{m.group(1)}-{m.group(2)}"
            sec = (m.group(3) or "").upper()
            out.append(f"{course} {sec}".strip())
        # Bare letter after "or" referring to the last course: "94700 B1 or H2"
        last_course = None
        for tok in re.findall(r"(\d{2}\s*-?\s*\d{3}|[A-Za-z][A-Za-z0-9]*)", chunk):
            parsed = parse_course_section_key(tok) or (
                (f"{m.group(1)}-{m.group(2)}", "") if (m := re.fullmatch(r"(\d{2})\s*-?\s*(\d{3})", tok)) else None
            )
            if parsed:
                last_course = parsed[0]
            elif last_course and re.fullmatch(r"[A-Za-z][A-Za-z0-9]*", tok):
                key = f"{last_course} {tok.upper()}"
                if key not in out:
                    out.append(key)
        return out

    avoid = tuple(keys(left))
    trigger = tuple(k.split()[0] if " " in k else k for k in keys(right)) or tuple(keys(right))
    if not avoid or not trigger:
        return None
    return SoftConstraint("avoid_if", avoid, trigger, raw, (program,) if program else ())


# ---------- Conflict Sheets --------------------------------------------------------------------------

def parse_conflict_sheets(source, report: ImportReport | None = None, *, hints: list[dict] | None = None,
                          tba_keys: list[str] | None = None, tabs: dict[str, str] | None = None):
    """11 program tabs → meetings (reviews kept) + real OR groups + notes / avoid-if constraints.

    ``hints`` (optional list) collects term words seen in tab names and header rows ({"source", "text"});
    ``tba_keys`` (optional list) collects the section keys whose meeting is TBA and therefore not a meeting row;
    ``tabs`` (optional dict) collects program -> the office's tab name (#111: the export names its tabs with them)."""
    report = report if report is not None else ImportReport()
    book = workbook_rows(source)
    rows_out: list[dict] = []
    or_groups: list[OrGroup] = []
    notes: list[str] = []
    constraints: list[SoftConstraint] = []
    seminar_cores: list[dict] = []  # 0-unit courses → program cores
    seen_keys: set[str] = set()
    # keys with only a TBA placeholder so far: a timed row on a later tab still adds its meeting (load_sections keeps
    # the time and drops the placeholder), so a TBA on one tab never hides a real time on another
    tba_only: set[str] = set()
    seen_meetings: set[tuple] = set()  # parsed (course, section, days, start) of every row kept
    seen_hints: set[str] = set()
    cols = ["course", "section", "title", "units", "days", "start", "end", "mini",
            "capacity", "enrolled", "room", "typed_capacity"]
    master_named = _master_tabs(book)
    if _looks_like_master(book):
        # A Master sheet in this slot: its courses tab has Course No / Section / Day headers too, but it is no program.
        report.errors.append(
            f"Conflict Sheets: this looks like the Master sheet, not the Conflict Sheets (tabs: {', '.join(book)}). "
            "Is this the right workbook for this slot?"
        )
        return pd.DataFrame(columns=cols), or_groups, notes, constraints, seminar_cores

    recognised: list[str] = []
    own_tab: set[str] = set()  # programs whose own tab (not a related program's) has named them (#111)
    skipped: list[str] = []
    for sheet, data in book.items():
        if sheet in master_named:
            continue  # a courses / Students / exemptions tab is never a program tab, so no program is named after it
        header = [str(c).strip() if c is not None else "" for c in data[0]] if data else []
        norms = [_norm_header(h) for h in header]
        program = alias_program(sheet)
        if hints is not None:
            for hint in (h for cell in (sheet, *header) for h in term_hints_in(cell)):
                if hint not in seen_hints:
                    seen_hints.add(hint)
                    hints.append({"source": "Conflict Sheets", "text": hint})

        def col(*names: str) -> int | None:
            for name in names:
                for i, n in enumerate(norms):
                    if n == name:
                        return i
            return None

        # A program tab is recognised by its headers, never by column position: a tab without Course No, Section
        # and Day headers (a Students tab, a room list, a note sheet) is skipped whole, so none of its cells can end
        # up in a message as a course or a section.
        c_course = col("course no", "course number", "course")
        c_sec = col("section", "sec")
        c_day = col("day", "days")
        if not data or c_course is None or c_sec is None or c_day is None:
            skipped.append(sheet)
            continue
        recognised.append(sheet)
        if tabs is not None:
            # One office tab per cohort, so the first tab naming a program is its tab; a later one naming the same
            # program is a duplicate the office keeps for itself. A program's own tab wins over a related program's
            # (an "AIM-16" tab keeps AIM-16 off the "AIM" tab). Hidden tabs never get here (workbook_rows skips them).
            if program not in own_tab:
                own_tab.add(program)
                tabs[program] = sheet
            for prog in related_programs(program):
                tabs.setdefault(prog, sheet)
        c_title = col("course title", "title")
        c_units = col("units")
        c_begin = col("begin time", "start time")
        c_end = col("end time")
        c_rday = col("review day")
        c_rbegin = col("review begin time")
        c_rend = col("review end time")

        current_or: OrGroup | None = None
        for rnum, row in enumerate(data[1:], 2):
            if row is None or all(_blank(v) for v in row):
                continue
            label = "" if _blank(_at(row, 0)) else _clean(_at(row, 0))
            course_raw = _at(row, c_course)
            sec_raw = _at(row, c_sec)
            title = "" if _blank(_at(row, c_title)) else _clean(_at(row, c_title))

            if _blank(course_raw) or _blank(sec_raw):
                note_text = title or label
                extra = " ".join(_clean(v) for v in row[11:] if not _blank(v))
                blob = " ".join(x for x in (note_text, extra) if x)
                if blob:
                    notes.append(f"conflict sheets [{sheet}] row {rnum}: {blob}")
                    constraint = parse_avoid_if(blob, program)
                    if constraint:
                        constraints.append(constraint)
                    else:
                        report.warnings.append(
                            f"conflict sheets [{sheet}] row {rnum}: note kept as a soft constraint / reminder"
                        )
                continue

            try:
                course = normalize_course(course_raw)
                section = _clean(sec_raw).upper()
                mini = mini_of(section)  # the Conflict Sheets have a Section column, no Session column
                units = _units(_at(row, c_units), mini)
                day = _at(row, c_day)
                begin = _at(row, c_begin)
                end = _at(row, c_end)
                key = f"{course} {section}"
                if units == 0:
                    for prog in related_programs(program):
                        seminar_cores.append({"program": prog, "course": course})
                if _blank(day) or _blank(begin) or _blank(end) or _is_tba(day) or _is_tba(begin) or _is_tba(end):
                    # 2026-11-05: kept as a section with no meeting time (it is offered); the row's own words about
                    # its dates (irregular meetings, a Monday session) are kept beside it for staff to read
                    dates = " ".join(_clean(v) for v in [label, *row[11:]] if not _blank(v) and not _is_or_label(_clean(v)))
                    report.inventory_note(
                        f"conflict sheets [{sheet}] row {rnum}: {key} has a TBA meeting; {TBA_KEPT}"
                        + (f" (the sheet says: {dates[:200]})" if dates else ""),
                        "tba", section=key,
                    )
                    if tba_keys is not None:
                        tba_keys.append(key)
                    if key not in seen_keys and key not in tba_only:
                        tba_only.add(key)
                        tba_rec = {"course": course, "section": section, "title": title, "units": units,
                                   "days": TBA_DAYS, "start": "", "end": "", "mini": mini, "capacity": 0, "enrolled": 0,
                                   "room": "", "typed_capacity": 0, "program_sheet": sheet}
                        seen_meetings.add(_meeting_sig(tba_rec))
                        rows_out.append(tba_rec)
                else:
                    parse_days(str(day).replace("\xa0", " "))
                    parse_time(begin)
                    parse_time(end)
                    rec = {
                        "course": course,
                        "section": section,
                        "title": title,
                        "units": units,
                        "days": _clean(day).upper(),
                        "start": begin if hasattr(begin, "hour") else _clean(begin),
                        "end": end if hasattr(end, "hour") else _clean(end),
                        "mini": mini,
                        "capacity": 0,
                        "enrolled": 0,
                        "room": "",
                        "typed_capacity": 0,
                        "program_sheet": sheet,
                    }
                    if key not in seen_keys:
                        seen_keys.add(key)
                        seen_meetings.add(_meeting_sig(rec))
                        rows_out.append(rec)
                    # Review session (often Friday): kept even when the section was first seen on another tab.
                    rday = _at(row, c_rday)
                    rbegin = _at(row, c_rbegin)
                    rend = _at(row, c_rend)
                    if not _blank(rday) and not _blank(rbegin) and not _blank(rend) and not _is_tba(rday):
                        parse_days(str(rday))
                        parse_time(rbegin)
                        parse_time(rend)
                        review = {**rec, "days": _clean(rday).upper(),
                                  "start": rbegin if hasattr(rbegin, "hour") else _clean(rbegin),
                                  "end": rend if hasattr(rend, "hour") else _clean(rend)}
                        # Compared by parsed values: a time cell on one tab and "9:00AM" on another are one review.
                        review_sig = _meeting_sig(review)
                        if review_sig not in seen_meetings:
                            seen_meetings.add(review_sig)
                            rows_out.append(review)

                if label and _is_or_label(label):
                    if current_or is None or current_or.label != label or current_or.sheet != sheet:
                        current_or = OrGroup(sheet=sheet, label=label, members=[])
                        or_groups.append(current_or)
                    if key not in current_or.members:
                        current_or.members.append(key)
                    current_or.rows.append(rnum)
                elif label:
                    notes.append(f"conflict sheets [{sheet}] {key}: {label}")
                    constraint = parse_avoid_if(label, program)
                    if constraint:
                        constraints.append(constraint)
            except (ValueError, TypeError) as exc:
                report.errors.append(f"conflict sheets [{sheet}] row {rnum}: {type(exc).__name__}")

    if not recognised:
        # One error, tab names only: no cell of an unrecognised tab is echoed.
        if master_named:
            report.errors.append(
                f"Conflict Sheets: this looks like the Master sheet, not the Conflict Sheets (tabs: {', '.join(book)}). "
                "Is this the right workbook for this slot?"
            )
        else:
            report.errors.append(
                f"Conflict Sheets: no tab has Course No / Section / Day headers (tabs: {', '.join(book) or 'none'}). "
                "Is this the right workbook for this slot?"
            )
        return pd.DataFrame(columns=cols), or_groups, notes, constraints, seminar_cores
    if skipped:
        report.warnings.append(
            f"Conflict Sheets: {len(skipped)} tab(s) skipped (no Course No / Section / Day headers): "
            f"{', '.join(skipped)}"
        )
    if master_named:
        report.warnings.append(
            f"Conflict Sheets: {len(master_named)} Master sheet tab(s) skipped: {', '.join(master_named)}"
        )
    df = pd.DataFrame(rows_out)
    if df.empty:
        report.errors.append("conflict sheets: no section rows parsed")
        return pd.DataFrame(columns=cols), or_groups, notes, constraints, seminar_cores
    for c in cols:
        if c not in df.columns:
            df[c] = 0 if c in ("capacity", "enrolled", "units", "typed_capacity") else ""
    return df[cols], or_groups, notes, constraints, seminar_cores


# ---------- Curriculum map ---------------------------------------------------------------------------

def parse_curriculum_map(source, report: ImportReport | None = None, *,
                         hints: list[dict] | None = None,
                         targets: dict[str, int] | None = None) -> tuple[pd.DataFrame, list[UnresolvedChoice]]:
    """Merged column-A blocks are program boundaries. ``(0 units)`` seminar rows are not banners.

    Multi-course cells (``;`` / ``or``) become placement groups — they stay required
    (exactly one) rather than being dropped. ``hints`` (optional list) collects the term words of the banners
    ("*This curriculum map applies to students starting at Heinz in F26." gives "Fall 2026"). ``targets`` (optional
    dict, #112) collects program -> core-unit target from a "Core units: N" line in the block (1..UNIT_TARGET_MAX; two
    lines that disagree give none and a warning).
    """
    from openpyxl import load_workbook

    report = report if report is not None else ImportReport()
    seen_hints: set[str] = set()

    def note_hints(cell) -> None:
        if hints is None or _blank(cell):
            return
        for hint in term_hints_in(cell):
            if hint not in seen_hints:
                seen_hints.add(hint)
                hints.append({"source": "Curriculum map", "text": hint})
    check_workbook(source)  # a full load makes a cell for every merged cell: the merge ranges are counted first
    wb = load_workbook(source, data_only=True)
    tabs = list(wb.sheetnames)
    visible = [sheet for sheet in wb.worksheets if sheet.sheet_state == "visible"]
    ws = wb.active if wb.active is not None and wb.active.sheet_state == "visible" else (visible[0] if visible else None)
    if ws is None:
        wb.close()
        report.errors.append(hidden_workbook_error("Curriculum map", tabs))
        return pd.DataFrame(columns=["program", "course"]), []
    merged = _merged_values(ws)
    # Row -> first row of the merged column-A block it is in (blocks of two or more rows: the program boundaries).
    a_blocks: dict[int, int] = {}
    for rng in ws.merged_cells.ranges:
        if rng.min_col == 1 and rng.max_row > rng.min_row:
            for r in range(rng.min_row, rng.max_row + 1):
                a_blocks[r] = rng.min_row
    cores: list[dict] = []
    choices: list[tuple[int, UnresolvedChoice]] = []
    programs: list[str] = []

    def courses_in(text: str) -> list[str]:
        return [f"{a}-{b}" for a, b in COURSE_IN_TEXT.findall(text)]

    def heading_kind(text: str) -> str:
        """"banner" (a program label), "unknown" (heading-shaped but not a program label) or "" (not a heading)."""
        t = collapse_ws(text)
        if not t or t.startswith("*"):
            return ""
        if t.lower().startswith("fall"):
            return ""
        if re.search(r"\belective\b", t, re.I) and not COURSE_IN_TEXT.search(t):
            return ""
        if UNITS_LINE.match(t):
            return ""  # a units line in column A is a cell of the block above it, never a heading (#112)
        if re.search(r"\(0\s*units?\)", t, re.I) and not COURSE_IN_TEXT.search(t):
            return ""
        if re.search(r"\bseminar\b", t, re.I) and not COURSE_IN_TEXT.search(t):
            return ""
        # A banner has no course number (or names two programs) and looks like a program label.
        if COURSE_IN_TEXT.search(t) and "and" not in t.lower():
            return ""
        return "banner" if _looks_like_program_label(t) and alias_programs(t) else "unknown"

    unknown_head = 0  # first row of the merged block whose heading was not recognised (0: none)
    skipped_under: dict[int, int] = {}  # that row -> courses not read under it
    target_lines: dict[str, list[tuple[int, int]]] = {}  # program -> [(row, units)] from "Core units: N" cells
    for rnum, row in enumerate(ws.iter_rows(min_row=1, max_col=3, values_only=False), 1):
        cells = []
        for c, cell in enumerate(row, 1):
            val = merged.get((rnum, c), cell.value)
            cells.append(val)
            note_hints(val)
        cells = cells + [None, None, None]
        a = "" if _blank(cells[0]) else _clean(cells[0])
        kind = heading_kind(a) if a else ""
        if kind == "banner":
            programs = alias_programs(a)
            unknown_head = 0
        elif kind == "unknown" and rnum in a_blocks:
            # A merged column-A block is a program boundary even when its label is not a program label: the previous
            # program ends here, and the block's courses are not given to it (nor to a program named by free text).
            programs = []
            unknown_head = a_blocks[rnum]
        rest = []
        for cell in cells[1:]:
            if _blank(cell):
                continue
            rest.append(_clean(cell))
        if a and kind != "banner" and a_blocks.get(rnum, rnum) == rnum:
            rest = [a, *rest]  # a merged block's text once, on its first row (not one warning per row of the block)
        if not programs:
            if unknown_head and any(courses_in(cell) for cell in rest):
                skipped_under[unknown_head] = skipped_under.get(unknown_head, 0) + 1
            continue
        for cell in rest:
            if re.search(r"\belective\b", cell, re.I) and not COURSE_IN_TEXT.search(cell):
                continue
            if re.search(r"\(0\s*units?\)", cell, re.I) and not COURSE_IN_TEXT.search(cell):
                report.warnings.append(
                    f"curriculum [{programs[0]}]: 0-unit seminar {cell!r} has no course number; "
                    "scheduled from Conflict Sheets / Students, not invented here"
                )
                continue
            found = courses_in(cell)
            if not found:
                t = collapse_ws(cell)
                m = CORE_UNITS_LINE.match(t)
                if m:
                    n = int(m.group(1))
                    if 1 <= n <= UNIT_TARGET_MAX:
                        # the banner's own programs, never related ones: AIM and AIM-16 are separate blocks on the map
                        for prog in programs:
                            target_lines.setdefault(prog, []).append((rnum, n))
                    else:
                        report.warnings.append(
                            f"Curriculum map row {rnum} [{programs[0]}]: {t!r} is not between 1 and {UNIT_TARGET_MAX} "
                            "units, so no target was read."
                        )
                elif UNITS_LINE.match(t) and not any(courses_in(c) for c in rest):  # not a per-course units column
                    report.warnings.append(
                        f"Curriculum map row {rnum} [{programs[0]}]: a units line was found ({t!r}) but it does not say "
                        "core units, so no target was read. Write it as 'Core units: 48' and convert again, or set "
                        "the target on Build settings."
                    )
                continue
            multi = len(found) > 1 or bool(re.search(r"\bor\b", cell, re.I)) or ";" in cell
            recipients = dict.fromkeys(related for prog in programs for related in related_programs(prog))
            explicit_priority = 2 if len(programs) == 1 else 1
            for related in recipients:
                if multi:
                    priority = explicit_priority if related in programs else 0
                    choices.append((priority, UnresolvedChoice(program=related, label=cell, courses=found, row=rnum, sheet=ws.title)))
                for course in found:
                    cores.append({"program": related, "course": course})

    wb.close()
    for prog, lines in target_lines.items():
        units = sorted({n for _, n in lines})
        if len(units) == 1:
            if targets is not None:
                targets[prog] = units[0]
        else:
            report.warnings.append(
                f"Curriculum map rows {' and '.join(str(r) for r in sorted({r for r, _ in lines}))} [{prog}]: "
                f"core-unit lines say {' and '.join(map(str, units))}; none was used."
            )
    for head_row, n in skipped_under.items():
        # the row only, never the heading's text (a wrong workbook in this slot would otherwise be echoed)
        report.warnings.append(
            f"Curriculum map row {head_row}: the program heading was not recognised, so {n} course row(s) under it "
            "were not read. Start the heading with the program code (for example MAM) and convert again."
        )
    df = pd.DataFrame(cores, columns=["program", "course"]).drop_duplicates()
    if df.empty:
        report.errors.append(
            f"Curriculum map: no program cores parsed (tabs: {', '.join(tabs) or 'none'}). "
            "Is this the right workbook for this slot?"
        )
    # Keep shared requirements, but prefer the same course set from an explicit block over its inherited copy.
    # A dedicated block also takes precedence over a shared banner for the program it names.
    best: dict[tuple[str, frozenset[str]], int] = {}
    for priority, choice in choices:
        key = (choice.program, frozenset(choice.courses))
        best[key] = max(priority, best.get(key, -1))
    return df, [choice for priority, choice in choices if priority == best[(choice.program, frozenset(choice.courses))]]


_PROGRAM_CODE = r"[A-Z][A-Z0-9-]{1,11}"


def _looks_like_program_label(text: str) -> bool:
    """A curriculum banner names a program: a known alias somewhere in it (``MSPPM (MS, MS3, MSDC 1st year)``,
    ``Health Care Analytics (HCA)``) or a code-shaped label (``MSDS``, ``AIM and AIM-16``). Free text such as a
    Conflict Sheets note (``already registered for this``) is not a banner, so a workbook in the wrong slot does not
    turn its cells into program names."""
    t = collapse_ws(text)
    if any(known_alias(tok) for tok in re.split(r"[^A-Za-z0-9-]+", t) if tok):
        return True
    head = re.split(r"\s*\(", t, maxsplit=1)[0].strip()
    return bool(re.fullmatch(rf"{_PROGRAM_CODE}(\s+(and|&|/)\s+{_PROGRAM_CODE})?", head))


# ---------- Master: Students -------------------------------------------------------------------------

@dataclass
class StudentsParse:
    students: pd.DataFrame
    exemptions: pd.DataFrame
    placements: dict
    extra_cores: list
    unknown_tracks: list[str] = field(default_factory=list)
    section_refs: list[tuple[str, str]] = field(default_factory=list)
    raw_tracks: list[str] = field(default_factory=list)
    exempt_courses: set[str] = field(default_factory=set)
    short_names: dict[str, str] = field(default_factory=dict)  # course -> the header's short name ("95-703": "DB")


def _empty_students_parse() -> StudentsParse:
    return StudentsParse(
        pd.DataFrame(columns=["andrew_id", "name", "program"]),
        pd.DataFrame(columns=["andrew_id", "course"]),
        {},
        [],
    )


def parse_master_students(
    source, report: ImportReport | None = None, *, placeholder_ids: bool = False, sets=(),
    cells: list[SheetCell] | None = None,
) -> StudentsParse:
    """Students tab: Andrew ID + a name layout + track. Names are then discarded.

    Name layout is either Last+First or a single full-name column (Name / Student Name: "Jane Doe" or "Doe, Jane").
    ``placeholder_ids`` (a Test term only): a row with a blank Andrew ID gets ``row0002`` (its spreadsheet row, four
    digits) and a blank name becomes "Student row 2", with ONE warning saying how many rows that was, so a copy of
    the Master sheet blanked for sharing can be rehearsed. Without it such rows are errors, as before.
    2026-11-20 (the build plan, 3.1): every course cell is read by read_exemption_cell against its column's course and
    this term's either-or ``sets``, and appended to ``cells`` (the convert's merge_sheet_cells decides what the build
    uses and what Upload asks). The placements and exemptions returned here keep only the cells that read as exempt or
    as a placement, so a caller that reads this tab alone still works.
    """
    report = report if report is not None else ImportReport()
    empty = _empty_students_parse()
    book = _book(source)
    sheet = _find_sheet(list(book), "students", "student", "slate")
    if sheet is None:
        report.errors.append(
            "Master sheet: no Students tab found (looked for a tab named Students or Student; "
            f"tabs: {', '.join(book) or 'none'}). Is this the right workbook for this slot?"
        )
        return empty
    rows = book[sheet]
    if not rows:
        report.errors.append("master sheet: Students sheet is empty")
        return empty
    header = list(rows[0])
    found_headers = [_norm_header(h) or "blank" for h in header if h not in (None, "")]
    c_id = _header_idx(header, "andrew id", "andrewid", "andrew", "student id", "user id")
    c_last = _header_idx(header, "last name", "last", "surname", "family name")
    c_first = _header_idx(header, "first name", "first", "given name", "preferred name")
    c_full = _header_idx(header, "student name", "full name", "legal name")
    if c_full is None:
        c_full = _header_idx(header, "name", exact=True)
    c_prog = _header_idx(header, "degree program track code", "track code", "program track", "program", "degree program")
    has_split = c_last is not None and c_first is not None
    has_full = c_full is not None
    if c_id is None:
        report.errors.append(
            "Students tab needs an Andrew ID column (Andrew ID, Student ID, or User ID). "
            f"Found headers: {', '.join(found_headers) or '(none)'}."
        )
        return empty
    if not has_split and not has_full:
        report.errors.append(
            "Students tab needs Last + First columns, or one Name / Student Name column "
            f"(e.g. “Jane Doe” or “Doe, Jane”). Found headers: {', '.join(found_headers) or '(none)'}."
        )
        return empty
    if c_prog is None:
        report.errors.append(
            "Students tab needs a program / track column. "
            f"Found headers: {', '.join(found_headers) or '(none)'}."
        )
        return empty

    skip = {c_id, c_prog}
    if c_last is not None:
        skip.add(c_last)
    if c_first is not None:
        skip.add(c_first)
    if c_full is not None:
        skip.add(c_full)
    course_cols: dict[int, str] = {}
    short_names: dict[str, str] = {}
    for i, name in enumerate(header):
        if i in skip:
            continue
        num = header_course_number(name)
        if num:
            course_cols[i] = num
            short = header_short_name(name)
            if short and num not in short_names:
                short_names[num] = short

    students: list[dict] = []
    exemptions: list[dict] = []
    placements: dict[str, dict[str, str]] = {}
    extra_cores: list[dict] = []
    seen_ids: set[str] = set()
    unknown_tracks: set[str] = set()
    section_refs: list[tuple[str, str]] = []
    raw_tracks: set[str] = set()
    exempt_courses: set[str] = set()
    placeholders: list[str] = []  # the placeholder IDs handed out (placeholder_ids only), in row order
    # with ``cells`` the convert's merge records the marks (and says "kept first" once); this tab's own copy is quiet
    own = ImportReport() if cells is not None else report
    email_ids = 0  # Andrew IDs typed as email addresses (the part before @ is kept)

    for rnum, row in enumerate(rows[1:], 2):
        if row is None or all(_blank(v) for v in row):
            continue
        track = "" if _blank(row[c_prog] if len(row) > c_prog else None) else _clean(row[c_prog])
        if track.lower() in ("degree program track code", "program", "track"):
            report.warnings.append(f"master sheet row {rnum}: duplicate header row skipped")
            continue
        raw_id = "" if _blank(_at(row, c_id)) else str(row[c_id]).strip().lower()
        if "@" in raw_id:
            email_ids += 1
            raw_id = raw_id.split("@", 1)[0]
        placeholder = not raw_id and placeholder_ids
        if placeholder:
            raw_id = f"row{rnum:04d}"
            placeholders.append(raw_id)
        if not raw_id:
            report.errors.append(f"master sheet row {rnum}: missing Andrew ID")
            continue
        raw_id = normalize_andrew_id(raw_id)
        if raw_id in seen_ids:
            report.errors.append(f"master sheet row {rnum}: duplicate Andrew ID {raw_id}")
            continue
        display_name = _compose_student_name(row, has_split, has_full, c_last, c_first, c_full)
        if not display_name and placeholder_ids:
            display_name = f"Student row {rnum}"
        if not display_name:
            report.errors.append(f"master sheet row {rnum}: missing student name")
            continue
        seen_ids.add(raw_id)
        track_key = collapse_ws(track)
        if track_key:
            raw_tracks.add(track_key)
        # Keep the raw (whitespace-normalized) code. Mapping is applied later from
        # guess_program_map — never silently drop the student or invent a program.
        program = track_key
        guessed = map_track_to_program(track) if track else ""
        if track_key and not known_alias(track_key):
            unknown_tracks.add(track_key)
        if not program:
            # the ID is named so the office can find the row (a placeholder ID is not: it is only the row number)
            who = "" if placeholder else f"{raw_id} has "
            report.warnings.append(f"master sheet row {rnum}: {who}no program / track; row left out")
            continue
        students.append({"andrew_id": raw_id, "name": display_name, "program": program})
        for col, course in course_cols.items():
            if col >= len(row) or _blank(row[col]):
                continue
            cell = row[col]
            read = read_exemption_cell(cell, course, sets)
            if cells is not None:
                cells.append(SheetCell(raw_id, "Students", rnum, course, read, _clean(cell)[:CELL_TEXT_MAX]))
            section_key = parse_course_section_key(cell)
            if section_key:
                section_refs.append((raw_id, f"{section_key[0]} {section_key[1]}"))
            if read.kind == "exempt":
                exemptions.append({"andrew_id": raw_id, "course": course})
                exempt_courses.add(course)
                _record_placement(placements, raw_id, course, "EXEMPT", own, f"master Students row {rnum}")
            elif read.kind == "placement":
                _record_placement(placements, raw_id, course, read.course, own, f"master Students row {rnum}")
            # 0-unit seminar columns (``0 units⏎93847``) are required for that student / program (read loosely, as
            # before the cell reader, so no program's cores move)
            loose = _course_in_cell(cell)
            if loose and loose != "EXEMPT":
                head = str(header[col] or "")
                if re.search(r"0\s*units", head, re.I) or re.search(r"seminar", head, re.I):
                    extra_cores.append({"program": guessed or program, "course": loose})

    for t in sorted(unknown_tracks):
        report.warnings.append(
            f"master sheet: program code {t!r} is unmapped; map it on Upload, nothing is guessed"
        )
    if email_ids:
        report.warnings.append(
            f"master sheet: {email_ids} Andrew ID(s) were email addresses; the part before @ was kept"
        )
    if placeholders:
        report.warnings.append(
            f"Students tab: {len(placeholders)} rows had no Andrew ID; placeholder IDs {placeholders[0]}… were "
            "assigned (Test term only)"
        )

    empty_stu = empty.students
    stu_df = pd.DataFrame(students)
    stu_out = stu_df[["andrew_id", "name", "program"]].drop_duplicates("andrew_id") if not stu_df.empty else empty_stu
    if stu_df.empty:
        report.warnings.append("master sheet: no student rows parsed")
    ex_df = pd.DataFrame(exemptions, columns=["andrew_id", "course"]).drop_duplicates()
    return StudentsParse(
        stu_out, ex_df, placements, extra_cores,
        unknown_tracks=sorted(unknown_tracks),
        section_refs=section_refs,
        raw_tracks=sorted(raw_tracks),
        exempt_courses=exempt_courses,
        short_names=short_names,
    )


# ---------- Master: courses tab ----------------------------------------------------------------------

MAX_ENROLLMENT_HEADERS = ("maximum enrollment", "maximum enrolment", "max enrollment", "max enrolment", "max enrl",
                          "enrl cap", "enrollment cap", "enrolment cap", "class capacity", "enrollment limit",
                          "max students")


def parse_master_course(source, report: ImportReport | None = None, *,
                        tba_keys: list[str] | None = None, zero_max: list[str] | None = None) -> pd.DataFrame:
    """``courses`` tab: combined ``NNNNN S`` key, Actual/Maximum Enrollment, Building Id + Room Number.

    Multiple rows per key are multiple meetings. ``-1`` units and padded TBA are tolerated.
    D/G/I/J are Erin’s formulas — we read cached values when present and never write them back.
    ``tba_keys`` (optional list) collects the section keys skipped as TBA (no meeting time); ``zero_max`` (optional
    list) the keys whose Maximum Enrollment is a typed 0, which ``capacity`` (0 for a blank max too) cannot tell apart.
    """
    report = report if report is not None else ImportReport()
    cols = ["course", "section", "title", "units", "days", "start", "end", "mini",
            "capacity", "enrolled", "room", "typed_capacity"]
    empty = pd.DataFrame(columns=cols)
    book = _book(source)
    sheet = _find_sheet(list(book), "courses", "course", "class", "classes", "offerings", "sdw")
    if sheet is None:
        report.warnings.append(
            f"Master sheet: no courses tab found (tabs: {', '.join(book) or 'none'}); "
            "sections come from Conflict Sheets only"
        )
        return empty
    rows = book[sheet]
    if not rows:
        report.warnings.append("master sheet: courses tab is empty")
        return empty
    header = list(rows[0])

    # Prefer exact headers so "Units (Course)" is not mistaken for Course.
    c_combined = _header_idx(header, "course", exact=True)
    c_course = _header_idx(header, "course no", "course number")
    c_subj = _header_idx(header, "subject")
    c_cat = _header_idx(header, "catalog nbr", "catalog number", "catalog")
    c_sec = _header_idx(header, "section", "class section")
    c_title = _header_idx(header, "long title", "course title", "class descr", "title", "descr")
    c_units = _header_idx(header, "units course", "units (course)", "units")
    c_day = _header_idx(header, "day", "days")
    c_begin = _header_idx(header, "begin time", "start time")
    c_end = _header_idx(header, "end time")
    c_mtg = _header_idx(header, "mtg pattern", "meeting pattern")
    c_max = _header_idx(header, *MAX_ENROLLMENT_HEADERS)
    c_actual = _header_idx(header, "actual enrollment", "tot enrl", "total enrl")
    c_typed = _header_idx(header, "room capacity")
    c_building = _header_idx(header, "building id", "building")
    c_room_no = _header_idx(header, "room number")
    c_room = _header_idx(header, "facility", "location", "facility id")
    c_session = _header_idx(header, "session", "mini")
    c_over = _header_idx(header, "over under", "over/under")

    combined_layout = c_combined is not None and c_sec is None
    if not combined_layout and (c_course is None and (c_subj is None or c_cat is None) or c_sec is None):
        if c_combined is None:
            report.errors.append(
                "master courses tab: need a Course column (combined '90401 A1') or course + section. "
                f"Found headers: {', '.join(_norm_header(h) for h in header if h)}"
            )
            return empty
        combined_layout = True
    if c_max is None:
        report.warnings.append(
            "courses tab: no Maximum Enrollment column found (looked for Maximum Enrollment, Max Enrollment, "
            "Enrl Cap, Enrollment Cap, Class Capacity); every section's max is unknown"
        )

    out: list[dict] = []
    computed_over = 0
    for rnum, row in enumerate(rows[1:], 2):
        if row is None or all(_blank(v) for v in row):
            continue
        try:
            course = section = ""
            if combined_layout or (c_combined is not None and (c_sec is None or _blank(row[c_sec] if c_sec is not None and len(row) > c_sec else None))):
                parsed = parse_course_section_key(row[c_combined] if c_combined is not None and len(row) > c_combined else None)
                if parsed:
                    course, section = parsed
            if not course and c_course is not None and not _blank(row[c_course] if len(row) > c_course else None):
                maybe = parse_course_section_key(row[c_course])
                if maybe:
                    course, section = maybe
                else:
                    course = normalize_course(row[c_course])
                    section = _clean(row[c_sec]).upper() if c_sec is not None and not _blank(row[c_sec] if len(row) > c_sec else None) else ""
            elif not course and c_subj is not None and c_cat is not None:
                course = normalize_course(f"{row[c_subj]}-{row[c_cat]}")
                section = _clean(row[c_sec]).upper() if c_sec is not None else ""
            if not course or not section:
                continue
            title = "" if c_title is None or _blank(row[c_title] if len(row) > c_title else None) else _clean(row[c_title])
            # The section letter decides the half (A1 / A2, A3 / A4; timeparse.mini_of). A Session / Mini column, when
            # a Master variant has one, is the fallback for a letter with no digit only ("Mini 2", "M1", "A3",
            # "Full"; the owner's decision 2, 2026-11-05); a value it cannot read leaves the offering in the full
            # semester and names the row, so no cell can move a course between halves unseen.
            session_cell = row[c_session] if c_session is not None and len(row) > c_session else None
            mini = mini_of(section, session_cell)
            session_note = mini_note(f"master courses row {rnum}", f"{course} {section}", section, session_cell)
            if session_note:
                report.warnings.append(session_note)
            units_raw = row[c_units] if c_units is not None and len(row) > c_units else None
            units = _units(units_raw, mini)
            if not _blank(units_raw) and int(float(str(units_raw).replace("\xa0", "").strip() or 0)) < 0:
                report.inventory_note(f"master courses row {rnum}: {course} {section} has -1 units (variable); stored as 0",
                                      "units", section=f"{course} {section}")
            days = start = end = ""
            tba = False
            if c_day is not None and c_begin is not None and c_end is not None:
                cells = [row[c] if len(row) > c else None for c in (c_day, c_begin, c_end)]
                if any(_is_tba(v) for v in cells):
                    tba = True
                elif not any(_blank(v) for v in cells):
                    days, start, end = cells
            elif c_mtg is not None and not _blank(row[c_mtg] if len(row) > c_mtg else None):
                mtg = _clean(row[c_mtg])
                if _is_tba(mtg):
                    tba = True
                m = re.match(r"([MTWRFSU]+)\s+(.+?)\s*[-–—]\s*(.+)", mtg, re.I)
                if m and not tba:
                    days, start, end = m.group(1), m.group(2), m.group(3)
            if days and (_is_tba(days) or _is_tba(start) or _is_tba(end)):
                tba = True
            if tba:
                # 2026-11-05: a TBA offering is still offered (93-861 A, max 40): kept as a section with no meeting
                # time, so its placements stand and Build can place it; it never clashes and is listed as TBA
                report.inventory_note(f"master courses row {rnum}: {course} {section} is TBA; {TBA_KEPT}", "tba",
                                      section=f"{course} {section}")
                if tba_keys is not None:
                    tba_keys.append(f"{course} {section}")
                days, start, end = TBA_DAYS, "", ""
            elif days:
                parse_days(str(days).replace("\xa0", " "))
                parse_time(start)
                parse_time(end)
                days = _clean(days).upper()
                start = start if hasattr(start, "hour") else _clean(start)
                end = end if hasattr(end, "hour") else _clean(end)
            else:
                report.inventory_note(
                    f"master courses row {rnum}: {course} {section} has no meeting time; skipped (not invented)",
                    "no_meeting", section=f"{course} {section}",
                )
                continue
            max_cell = row[c_max] if c_max is not None and len(row) > c_max else None
            max_enr = _as_int(max_cell)
            if zero_max is not None and max_enr == 0 and not _blank(max_cell) and re.search(r"\d", str(max_cell)):
                zero_max.append(f"{course} {section}")  # a typed 0 is a max, not a blank
            actual = _as_int(row[c_actual] if c_actual is not None and len(row) > c_actual else None)
            typed = _as_int(row[c_typed] if c_typed is not None and len(row) > c_typed else None)
            if c_building is not None or c_room_no is not None:
                room = join_building_room(
                    row[c_building] if c_building is not None and len(row) > c_building else "",
                    row[c_room_no] if c_room_no is not None and len(row) > c_room_no else "",
                )
            elif c_room is not None and not _blank(row[c_room] if len(row) > c_room else None):
                room = _clean(row[c_room])
            else:
                room = ""
            if c_over is None or _blank(row[c_over] if len(row) > c_over else None):
                computed_over += 1
            out.append({
                "course": course, "section": section, "title": title, "units": units,
                "days": days, "start": start, "end": end, "mini": mini,
                "capacity": max_enr, "enrolled": actual, "room": room, "typed_capacity": typed,
            })
        except (ValueError, TypeError):
            report.errors.append(f"master courses row {rnum}: could not read this offering (values not quoted)")
    if computed_over:
        report.warnings.append(
            f"courses tab: computed over/under for {computed_over} row(s) that were missing column G "
            "(actual enrollment vs maximum enrollment)"
        )
    # The same section, days and start time listed twice is one meeting (compared by parsed values).
    deduped: list[dict] = []
    seen_sigs: set[tuple] = set()
    for rec in out:
        sig = _meeting_sig(rec)
        if sig in seen_sigs:
            continue
        seen_sigs.add(sig)
        deduped.append(rec)
    if len(deduped) < len(out):
        report.warnings.append(
            f"courses tab: {len(out) - len(deduped)} duplicate row(s) removed (the same section, days and time listed twice)"
        )
    out = deduped
    if not out:
        report.warnings.append("master courses tab: no section rows parsed")
    return pd.DataFrame(out, columns=cols)


# ---------- Exemption tabs ---------------------------------------------------------------------------

EXEMPTION_TAB_NOTE = (
    "Exemption tabs named for a course can list only Andrew ID and name. Everyone listed is exempt. "
    "If the tab has an exempt/placement column, enter a decision for each student. "
    "A cell that starts with Exempt, Exempted, Waived or Waiver means exempt from that course's requirement. "
    "A course number or a section such as 90711 A places the student in that course. "
    "Upload lists every other cell for you to answer."
)
NO_COURSE_EXEMPT = ("EXEMPT on a tab named for no course; not applied (name the tab for its course, e.g. "
                    "'90711 exemptions')")


def parse_master_placement_tabs(source, report: ImportReport | None = None, *, sets=(),
                                cells: list[SheetCell] | None = None) -> tuple[dict[str, dict[str, str]], set[str]]:
    """``NNNNN exemptions`` tabs (and any tab named for one course, or with a result column). Last/First are ignored.
    Empty tabs produce the format note once. 2026-11-20 (the build plan, 3.1): every result or course cell is read by
    read_exemption_cell against the tab's course (a course column against its own course; a tab named for no course
    against none) and appended to ``cells``. For a named exemption roster with identity columns only, listing a
    student is the exemption. An empty decision on a tab with decision columns is unreadable.
    merge_sheet_cells decides what the build uses. The placements returned keep the cells that
    read as exempt or as a placement (first kept), for a caller that reads the tabs alone. A tab whose name contains
    "preference" is never read here (preferences.parse_preference_tabs reads it)."""
    from .preferences import is_preference_tab

    report = report if report is not None else ImportReport()
    skip = {"students", "student", "course", "courses", "class", "classes", "offerings", "sdw"}
    book = _book(source)
    placements: dict[str, dict[str, str]] = {}
    tab_courses: set[str] = set()
    saw_empty_exempt = False
    email_ids = 0
    own = ImportReport() if cells is not None else report  # the merge says "kept first" when it records the marks

    def keep(aid: str, rnum: int, sheet: str, course: str, cell) -> bool:
        read = read_exemption_cell(cell, course or None, sets)
        if cells is not None:
            cells.append(SheetCell(aid, sheet, rnum, course, read, _clean(cell)[:CELL_TEXT_MAX]))
        if read.kind == "unreadable" and read.why == "no_course":
            report.warnings.append(f"master [{sheet}] row {rnum}: {NO_COURSE_EXEMPT}")
        if read.kind not in ("exempt", "placement"):
            return False
        value = "EXEMPT" if read.kind == "exempt" else read.course
        _record_placement(placements, aid, course or read.course, value, own, f"master [{sheet}] row {rnum}")
        return True

    for sheet, rows in book.items():
        if is_preference_tab(sheet):
            continue
        if sheet.strip().lower() in skip:
            continue
        if not rows:
            continue
        header = list(rows[0])
        id_headers = ("andrew id", "andrewid", "andrew", "student id")
        c_id = _header_idx(header, *id_headers)
        if c_id is None:
            continue
        c_result = _header_idx(header, "exempt placement", "exempt/placement", "placement", "result", "exam", "outcome")
        tab_course = None
        m = EXEMPT_TAB.match(sheet.strip())
        if m:
            tab_course = f"{m.group(1)}-{m.group(2)}"
            tab_courses.add(tab_course)
        else:  # any tab named for one course ("90-711 exam", "90711 placement") reads its result column (PR #131 review)
            # bounded on both sides (PR #131 review): "F26 90711 placement" is 90-711, never 26-907
            named = TAB_COURSE.search(sheet)
            if named:
                tab_course = f"{named.group(1)}-{named.group(2)}"
        result_cols = [c_result] if c_result is not None else []
        course_cols: dict[int, str] = {}
        for i, name in enumerate(header):
            if i == c_id:
                continue
            num = header_course_number(name)
            if num:
                course_cols[i] = num
            elif i not in result_cols and any(w in _norm_header(name) for w in ("place", "result", "exam", "exempt")):
                result_cols.append(i)
        if not course_cols and not result_cols and not tab_course:
            continue
        identity_headers = {
            *id_headers, "last", "last name", "first", "first name",
            "name", "student name", "full name", "program", "degree program track code", "program track code", "track",
        }
        identity_cols = {i for i, name in enumerate(header) if _norm_header(name) in identity_headers}
        exemption_roster = (m is not None and _norm_header(header[c_id]) in id_headers
                            and all(i in identity_cols or _blank(name) for i, name in enumerate(header)))
        used = 0
        data_rows = 0
        for rnum, row in enumerate(rows[1:], 2):
            if row is None or _blank(row[c_id] if len(row) > c_id else None):
                continue
            data_rows += 1
            if "@" in str(row[c_id]):
                email_ids += 1
            aid = normalize_andrew_id(str(row[c_id]).strip().lower().split("@", 1)[0])
            if exemption_roster:
                extra = next((value for i, value in enumerate(row) if i not in identity_cols and not _blank(value)), None)
                if extra is None:
                    used += keep(aid, rnum, sheet, tab_course or "", "EXEMPT")
                elif cells is not None:
                    cells.append(SheetCell(aid, sheet, rnum, tab_course or "", CellRead("unreadable", why="words"),
                                           _clean(extra)[:CELL_TEXT_MAX]))
                continue
            filled = 0
            for i, course in course_cols.items():
                if i >= len(row) or _blank(row[i]):
                    continue
                filled += 1
                used += keep(aid, rnum, sheet, course, row[i])
            for i in result_cols:
                if i is None or i >= len(row) or _blank(row[i]):
                    continue
                filled += 1
                # a result column of a tab named for one course ("90-711 exam") is read against that course; on a tab
                # named for no course a placement names its own course (PR #131 review: it used to be dropped)
                used += keep(aid, rnum, sheet, tab_course or "", row[i])
            if not filled and (tab_course or result_cols) and cells is not None:
                # the student is listed on the tab, but the cell is blank: Upload asks (never read as "not exempt")
                cells.append(SheetCell(aid, sheet, rnum, tab_course or "", CellRead("unreadable", why="blank"), ""))
        if EXEMPT_TAB.match(sheet.strip()) and data_rows == 0:
            saw_empty_exempt = True
        if used:
            report.warnings.append(f"master [{sheet}]: read {used} exemption/placement cell(s)")
    if saw_empty_exempt:
        report.warnings.append(EXEMPTION_TAB_NOTE)
    if email_ids:
        report.warnings.append(
            f"master exemption tabs: {email_ids} Andrew ID(s) were email addresses; the part before @ was kept"
        )
    return placements, tab_courses


# ---------- Rooms ------------------------------------------------------------------------------------

# Headers of a course or student list (both courses-tab layouts, the Students tab), never of a room list. "Class
# Capacity" and "Max Students" are left out: a room list may use them for a room's seats.
COURSE_LIST_HEADERS = ("course", "course no", "course number", "andrew id", "section", "class section", "subject",
                       "catalog nbr", "catalog number", "actual enrollment", "tot enrl",
                       *(h for h in MAX_ENROLLMENT_HEADERS if h not in ("class capacity", "max students")))


def parse_room_capacity(source, report: ImportReport | None = None) -> pd.DataFrame:
    """``Room Number`` + ``Capacity`` on the first visible tab. Both headers are required: a workbook without them
    (a curriculum map, a courses tab) is an error naming the tabs, never read by column position."""
    report = report if report is not None else ImportReport()
    empty = pd.DataFrame(columns=["room", "capacity"])
    book = workbook_rows(source)
    tabs = list(book)
    if _master_tabs(tabs):
        # A room list has no courses, Students or exemptions tab; a Master sheet's courses tab has room columns too.
        report.errors.append(
            f"Room capacity: this looks like the Master sheet, not a room list (tabs: {', '.join(tabs)}). "
            "Is this the right workbook for this slot?"
        )
        return empty
    rows_in = next((rows for rows in book.values() if rows), None)
    if rows_in is None:
        # no visible tab with rows (hidden-only or empty): an error naming the slot, like the other three parsers
        report.errors.append(
            f"Room capacity: no rows on any visible tab (tabs: {', '.join(tabs) or 'none'}). "
            "Is this the right workbook for this slot?"
        )
        return empty
    header = list(rows_in[0])
    wrong_slot = (
        f"Room capacity: no Room Number and Capacity headers found on the first tab (tabs: {', '.join(tabs) or 'none'}). "
        "Is this the right workbook for this slot?"
    )
    if _header_idx(header, *COURSE_LIST_HEADERS, exact=True) is not None:
        report.errors.append(wrong_slot)  # a courses or Students tab also has room columns; it is not a room list
        return empty
    c_room = _header_idx(header, "room number", "room", "facility", "location", "space")
    c_cap = _header_idx(header, "capacity", "seats", "cap")
    if c_room is not None and "old" in _norm_header(header[c_room]):
        c_room = None
        for i, h in enumerate(header):
            n = _norm_header(h)
            if n and "old" not in n and ("room" in n.split() or n in ("room", "facility", "location", "space")):
                c_room = i
                break
    if c_room is None or c_cap is None or c_room == c_cap:
        report.errors.append(wrong_slot)
        return empty
    rows = []
    skipped_blank = 0
    for rnum, row in enumerate(rows_in[1:], 2):
        if row is None or all(_blank(v) for v in row):
            skipped_blank += 1
            continue
        if len(row) <= max(c_room, c_cap):
            skipped_blank += 1
            continue
        if _blank(row[c_room]) or _blank(row[c_cap]):
            skipped_blank += 1
            continue
        room = _clean(row[c_room])
        if re.fullmatch(r"(NEW|EXEC\s*ED|OLD)", room, re.I):
            report.warnings.append(f"room capacity row {rnum}: {room!r} is not a room number; skipped")
            continue
        try:
            cap = _as_int(row[c_cap])
        except (ValueError, TypeError):
            report.warnings.append(f"room capacity row {rnum}: capacity is not a number")
            continue
        if cap > 0:
            rows.append({"room": room, "capacity": cap})
        else:
            report.warnings.append(f"room capacity row {rnum}: room has no usable seat count")
    if skipped_blank:
        report.warnings.append(f"room capacity: skipped {skipped_blank} blank row(s)")
    if not rows:
        report.warnings.append("room capacity: no room / seat rows parsed")
    return pd.DataFrame(rows, columns=["room", "capacity"])


def apply_room_caps(sections: pd.DataFrame, rooms: pd.DataFrame, report: ImportReport | None = None, *,
                    zero_max: set[str] | list[str] | None = None,
                    overrides: dict[str, tuple[str, int]] | None = None,
                    drift: list[dict] | None = None) -> pd.DataFrame:
    """Join Building Id + Room Number onto the room sheet and set each section's limit (round 9: the smaller of the
    max and the room).

    The room's seats: the capacity edited in the app for that room (``overrides``, normalized room name -> (room,
    seats), rooms.room_overrides_from), else the room sheet's match, else the typed room Capacity. ``capacity`` is the
    limit, rooms.section_limit: the smaller of the courses tab's Maximum Enrollment and the room's seats, the one that
    is known when the other is not. ``max_enrollment`` (new column) is the max as typed: blank when none was, 0 for a
    typed 0. ``room_capacity`` is the room's seats as the files give them (the room sheet, else the typed Capacity),
    without the app's edit: every build applies the edits saved then (src/lib/rooms.ts withRoomCaps), so a capacity
    cleared after this convert goes back to the sheet's number. A room smaller than the max is flagged (the room is
    the limit); a typed room Capacity that disagrees with the room sheet is flagged (e.g. HBH 1006 typed 34 vs sheet
    38). Round 10 (K2): a capacity edited in the app is named only when the files say another number ("Room HBH 1006:
    the room sheet says 60, your saved capacity is 45; kept 45"), and each such room goes into ``drift`` as {room,
    sheet: the files' seats, saved, typed: the files' number is the courses tab's typed Capacity, no room sheet row}
    for Upload's notice; an edit the files agree with, or a room the files give no seats for, says nothing.
    ``zero_max``: the section keys whose Maximum Enrollment is a typed 0 (``parse_master_course``): a max, not a
    blank, but the engine reads a limit of 0 as "no max", so the room's seats stay the limit, with a warning.
    """
    report = report if report is not None else ImportReport()
    if sections is None or sections.empty:
        return sections
    out = sections.copy()
    for col, default in (("room", ""), ("capacity", 0), ("typed_capacity", 0), ("enrolled", 0)):
        if col not in out.columns:
            out[col] = default
    lookup: dict[str, tuple[str, int]] = {}
    listed: dict[str, set[int]] = {}
    if rooms is not None and not rooms.empty:
        for _, r in rooms.iterrows():
            key = normalize_room(r["room"])
            if not key:
                continue
            cap = int(r["capacity"])
            listed.setdefault(key, set()).add(cap)
            if key not in lookup:
                lookup[key] = (str(r["room"]), cap)
                continue
            lookup[key] = (lookup[key][0], min(lookup[key][1], cap))  # the smaller seats, as roomSheetRooms
        report.warnings.extend(duplicate_room_warnings(
            {k: (lookup[k][0], listed[k], lookup[k][1]) for k in lookup}))
    edited = dict(overrides or {})
    unmatched: dict[str, set[str]] = {}  # room as typed -> the section keys that name it
    typed_disagree: set[tuple[str, int, int]] = set()
    changed: dict[str, tuple[str, int, int, bool]] = {}  # room key -> (room, saved seats, the files' seats, typed)
    smaller: dict[str, tuple[str, int, int]] = {}  # section key -> (room, seats, max): the room is below the max
    no_max_room: dict[str, tuple[str, int]] = {}  # section key -> (room, seats): no max, the room is the limit
    no_max_no_room: set[str] = set()
    zero_keys = set(zero_max or ())
    typed_zero: list[str] = []  # section keys whose max is a typed 0, in order
    caps: list[int] = []
    room_caps: list[int] = []
    typed_max: list[object] = []
    for _, row in out.iterrows():
        room = str(row.get("room") or "").strip()
        typed = _as_int(row.get("typed_capacity"))
        max_enr = _as_int(row.get("capacity"))  # Maximum Enrollment from the courses tab
        key = normalize_room(room)
        where = f"{row.get('course') or ''} {row.get('section') or ''}".strip()
        seats = 0
        room_label = room
        if key and key in lookup:
            room_label, seats = lookup[key]
            if typed and typed != seats:
                typed_disagree.add((room_label, typed, seats))
        else:
            seats = typed
            if room and key not in edited:
                unmatched.setdefault(room, set()).add(where)
        files_seats = seats  # the files' number, kept as room_capacity
        if key and key in edited:
            seats = edited[key][1]
            # round 10 (K2): drift only where the files give a number and it is not the saved one
            if files_seats and files_seats != seats:
                changed.setdefault(key, (room_label or edited[key][0], seats, files_seats, key not in lookup))
        if max_enr > 0:
            limit = section_limit(max_enr, seats)
            if seats and seats < max_enr:
                smaller.setdefault(where, (room_label or "?", seats, max_enr))
            typed_max.append(max_enr)
        elif where in zero_keys:
            # a typed 0 is not a blank, and the warning says so; but the engine reads a limit of 0 as "no max", so
            # keeping 0 would open a closed section to everyone: the room's seats stay the limit until the office
            # fixes the sheet (round 8 code review)
            limit = section_limit(0, seats)
            if where not in typed_zero:
                typed_zero.append(where)
            typed_max.append(0)
        elif seats > 0:
            limit = seats
            no_max_room.setdefault(where, (room_label or "?", seats))
            typed_max.append(None)
        else:
            limit = 0
            no_max_no_room.add(where)
            typed_max.append(None)
        caps.append(limit)
        room_caps.append(files_seats)
    out["capacity"] = caps
    out["max_enrollment"] = pd.Series(typed_max, index=out.index, dtype=object)
    out["room_capacity"] = room_caps
    for room_label, typed, seats in sorted(typed_disagree):
        report.warnings.append(
            f"Room {room_label}: typed capacity {typed}, room sheet says {seats}; using the room sheet's {seats} seats"
        )
    for _key, (room_label, saved, files_seats, typed) in sorted(changed.items()):
        where = "courses tab" if typed else "room sheet"
        report.warnings.append(f"Room {room_label}: the {where} says {files_seats}, your saved capacity is {saved}; kept {saved}")
        if drift is not None:
            drift.append({"room": room_label, "sheet": files_seats, "saved": saved, "typed": typed})
    if len(smaller) > 5:
        examples = ", ".join(list(smaller)[:3])
        report.warnings.append(
            f"{len(smaller)} sections have a max larger than their room (e.g. {examples}); "
            "the room's seats are the limit; check the rooms"
        )
    else:
        for where, (room_label, seats, max_enr) in smaller.items():
            report.warnings.append(
                f"Room {room_label} seats {seats} but {where} has max {max_enr}: the room's {seats} seats are the limit."
            )
    for where, (room_label, seats) in no_max_room.items():
        report.warnings.append(f"{where} has no Maximum Enrollment; using the room's {seats} seats")
    for where in typed_zero:
        report.warnings.append(
            f"{where} has a Maximum Enrollment of 0. A limit of 0 would mean no max, so the room's seats are used "
            "until the sheet is fixed. If the section is closed, take it off the courses tab."
        )
    if no_max_no_room:
        report.warnings.append(f"{len(no_max_no_room)} sections have no max and no known room capacity")
    for room in sorted(unmatched):
        report.inventory_note(
            f"Room {room!r} is not in the room capacity sheet (seats unknown unless typed on the courses tab)",
            "room_unknown", room=room, sections=sorted(unmatched[room]),
        )
    if lookup:
        known = int((out["room_capacity"] > 0).sum())
        report.warnings.append(f"Room seats known for {known} of {len(out)} section row(s)")
    return out


def merge_course_onto_conflict(conflict: pd.DataFrame, course: pd.DataFrame,
                               report: ImportReport | None = None) -> pd.DataFrame:
    """``courses`` tab is the inventory (meetings, enrollment, room). Conflict Sheets add reviews / extras.

    Meetings are compared by parsed days and start time (a time cell and the text "12:30PM" are one meeting). A
    Conflict Sheets meeting on the same days as a courses-tab meeting of that section but at another time is left
    out with a warning: the courses tab is the inventory. A courses-tab row repeated exactly is kept once.
    """
    report = report if report is not None else ImportReport()
    if course is None or course.empty:
        return conflict
    if conflict is None or conflict.empty:
        return course
    rows: list[dict] = []
    seen: set[tuple] = set()
    by_key: dict[tuple[str, str], dict] = {}
    inventory_days: dict[tuple[str, str], dict[str, int | str]] = {}  # (course, section) -> parsed days -> start
    duplicates = 0
    for rec in course.to_dict("records"):
        key = (rec["course"], rec["section"])
        by_key.setdefault(key, rec)
        sig = _meeting_sig(rec)
        if sig in seen:
            duplicates += 1
            continue
        seen.add(sig)
        inventory_days.setdefault(key, {}).setdefault(sig[2], sig[3])
        rows.append(dict(rec))
    for rec in conflict.to_dict("records"):
        key = (rec["course"], rec["section"])
        extra = by_key.get(key)
        if extra:
            rec = dict(rec)
            for fld in ("room", "title"):
                if extra.get(fld) and not rec.get(fld):
                    rec[fld] = extra[fld]
            for fld in ("capacity", "enrolled", "typed_capacity"):
                if extra.get(fld) and not rec.get(fld):
                    rec[fld] = extra[fld]
        sig = _meeting_sig(rec)
        if sig in seen:
            continue
        if extra is not None and sig[2] in inventory_days.get(key, {}):
            report.warnings.append(
                f"{key[0]} {key[1]}: {TIME_DISAGREES}: Conflict Sheets say {_fmt_meeting(sig[2], sig[3])}, the courses "
                f"tab says {_fmt_meeting(sig[2], inventory_days[key][sig[2]])}; using the courses tab"
            )
            continue
        if extra is not None and sig[2] != TBA_DAYS and set(inventory_days.get(key, {})) == {TBA_DAYS}:
            report.warnings.append(
                f"{key[0]} {key[1]}: {TIME_DISAGREES}: Conflict Sheets say {_fmt_meeting(sig[2], sig[3])}, the courses "
                "tab says TBA; using the Conflict Sheets time"
            )
        if extra is not None and sig[2] == TBA_DAYS and inventory_days.get(key) and TBA_DAYS not in inventory_days[key]:
            # the reverse (PR #131 review): timed on the courses tab, TBA on this tab; the courses tab's time is kept
            # and the TBA placeholder adds nothing (load_sections drops it beside a timed row)
            times = ", ".join(_fmt_meeting(d, t) for d, t in inventory_days[key].items())
            report.warnings.append(
                f"{key[0]} {key[1]}: {TIME_DISAGREES}: Conflict Sheets say TBA, the courses tab says {times}; "
                "using the courses tab"
            )
            continue
        seen.add(sig)
        rows.append(dict(rec))
    if duplicates:
        report.warnings.append(
            f"courses tab: {duplicates} duplicate row(s) removed (the same section, days and time listed twice)"
        )
    return pd.DataFrame(rows)


# The words every "same courses, another order" warning holds (group_warnings' `either_or_repeat` group reads them).
SAME_COURSES_AGAIN = "lists the same courses as"


def _same_courses_again(again: UnresolvedChoice, first: UnresolvedChoice) -> str:
    """The convert warning for a Curriculum map cell that lists, for one program, the courses of a cell listed before it
    in another order (_groups_from_choices): the program, both cells (row and text; a choice kept on file has no row),
    which order the build uses, and what to change."""
    def cell(c: UnresolvedChoice) -> str:
        return f"row {c.row} {c.label!r}" if c.row else repr(c.label)

    source = CURRICULUM_ON_FILE if again.on_file else "Curriculum map"
    used = tuple(dict.fromkeys(first.courses))
    return (f"{source} [{again.program}]: {cell(again)} {SAME_COURSES_AGAIN} {cell(first)}, in another order. They are "
            f"one either-or requirement for {again.program}, so the order listed first is used: {used[0]} is the first "
            "course, the one a student takes by default. List the requirement once on the Curriculum map, in the order "
            "you mean, and convert again.")


def _groups_from_choices(choices: list[UnresolvedChoice], or_groups: list[OrGroup],
                         warnings: list[str] | None = None) -> list[PlacementGroup]:
    groups: list[PlacementGroup] = []  # 2026-11-05: this term's files only, no built-in groups
    seen: set[str] = set()
    # review (2026-11-20): a Curriculum map cell joins a group only with the SAME courses in the SAME order. The order is
    # the rule since the owner's either-or model: the first course is the default, and the saved exempt answer is keyed
    # by the exact course list (models.exempt_rule_key). Two programs whose cells list the same courses in another order
    # get a group each, so neither takes the other's default or key. A Conflict Sheets OR run, which has no first
    # course, still joins any group with the same courses (by_set).
    by_order: dict[tuple[str, ...], str] = {}
    by_set: dict[tuple[str, ...], str] = {}
    # review (2026-11-22): one requirement per program and set of courses. A program whose map lists the same courses
    # again in another order ("Python 2 or DFP (90-819; 95-888)", then "DFP or Python 2 (95-888; 90-819)") got a second
    # group, of its own or by joining another program's group of that order; each undecided group adds its first course
    # (models.required_courses), so a student with no placement was placed in both courses of one cell. The cell listed
    # first for the program is the requirement: its order gives the default and the saved exempt answer's key. A later
    # one adds nothing for that program and is named in a warning (SAME_COURSES_AGAIN), so staff correct the map. Two
    # programs that order the courses differently still get a group each. (program, the courses as a set) -> that cell
    listed_first: dict[tuple[str, frozenset[str]], UnresolvedChoice] = {}
    # One warning per program and repeated cell.
    said: set[str] = set()

    def join(gid: str, programs) -> None:
        nonlocal groups
        groups = [g if g.id != gid else PlacementGroup(g.id, g.courses, tuple(dict.fromkeys([*g.programs, *programs])))
                  for g in groups]

    for i, c in enumerate(choices):
        courses = tuple(dict.fromkeys(c.courses))
        if len(courses) < 2:
            continue
        if c.program:
            first = listed_first.setdefault((c.program, frozenset(courses)), c)
            if first is not c:
                if tuple(dict.fromkeys(first.courses)) != courses and warnings is not None:
                    note = _same_courses_again(c, first)  # names the program and both cells: the same cell, the same words
                    if note not in said:
                        said.add(note)
                        warnings.append(note)
                continue
        existing = by_order.get(courses)
        if existing:
            if c.program:
                join(existing, [c.program])
            continue
        gid = f"choice_{c.program}_{i}"
        if gid not in seen:
            groups.append(PlacementGroup(gid, courses, (c.program,)))
            seen.add(gid)
            by_order[courses] = gid
            by_set.setdefault(tuple(sorted(courses)), gid)
    for sheet, run in _or_runs(or_groups):
        # the same runs of touching OR blocks as build_choice_items (PR #131 review): "90819 OR" then "95888 OR" on one
        # tab is one choice, so it is one group too, and the Master's pick in it stays on record
        courses = tuple(dict.fromkeys(m.rsplit(" ", 1)[0] for g in run for m in g.members if " " in m))
        if len(courses) < 2:
            continue
        programs = tuple(related_programs(alias_program(sheet)))
        # review (2026-11-21): a program that already has a group sharing a course with this run (its own map cell, in
        # either order, or an earlier run) keeps only that group. Joining another group too would make two either-or
        # requirements of one, and each undecided group adds its first course (models.required_courses), so the
        # student would be placed in two courses of one cell. A run listing other courses than that group is named.
        kept = []
        for p in programs:
            own = next((g for g in groups if p in g.programs and set(g.courses) & set(courses)), None)
            if own is None:
                kept.append(p)
            elif set(own.courses) != set(courses) and warnings is not None:
                warnings.append(
                    f"conflict sheets [{sheet}] OR {' / '.join(courses)}: {p} already has the either-or requirement "
                    f"({'; '.join(own.courses)}); that one is used and this OR is not added for {p}"
                )
        programs = tuple(kept)
        if not programs:
            continue
        existing = by_set.get(tuple(sorted(courses)))
        if existing:
            # the same alternatives already form a group (another program's curriculum or tab): this tab's programs
            # join it, since a group applies only to the programs it names (PR #131 review)
            join(existing, programs)
            continue
        gid = f"or_{alias_program(sheet)}_{'_'.join(g.label for g in run)}".lower().replace(" ", "_")[:40]
        if gid not in seen:
            groups.append(PlacementGroup(gid, courses, programs))
            seen.add(gid)
            by_set[tuple(sorted(courses))] = gid
    return groups


def _or_runs(or_groups: list[OrGroup]) -> list[tuple[str, list[OrGroup]]]:
    """Conflict Sheets OR blocks as the choices they spell: per tab, consecutive labelled blocks whose rows touch
    (within two rows) form one run (``90819 OR`` then ``95888 OR`` = "90-819 or 95-888"). One rule for the choice
    items and the placement groups."""
    by_sheet: dict[str, list[OrGroup]] = {}
    for g in or_groups:
        if g.members:
            by_sheet.setdefault(g.sheet, []).append(g)
    out: list[tuple[str, list[OrGroup]]] = []
    for sheet, groups in by_sheet.items():
        run: list[OrGroup] = []
        for g in sorted(groups, key=lambda x: min(x.rows or [0])):
            if run and g.rows and run[-1].rows and min(g.rows) - max(run[-1].rows) > 2:
                out.append((sheet, run))
                run = []
            run.append(g)
        if run:
            out.append((sheet, run))
    return out


def build_choice_items(choices: list[UnresolvedChoice], or_groups: list[OrGroup],
                       titles: dict[str, str] | None = None, offered: set[str] | None = None,
                       groups: list[PlacementGroup] | None = None) -> list[dict]:
    """The "course A or course B" decisions Erin must make before Build, one per (program, set of alternatives).

    Curriculum-map choices carry their program and row. Conflict Sheets "OR" blocks are alternatives written as
    consecutive labelled blocks on a program tab (``90819 OR`` then ``95888 OR``): blocks whose rows touch form one
    choice. The same decision found in both files is one item with two sources. A block with a single course has
    nothing to choose and gives no item. Nothing is picked here. ``groups`` (review, 2026-11-21): the placement groups
    _groups_from_choices made from the same files. An OR run's item is offered to a program only when the program has a
    group with exactly the run's courses (the run's own, or its map cell's): a program _groups_from_choices kept out of
    the run (its own cell overlaps the run with other courses) gets no item, so a pick can never add it to a second
    group of one cell."""
    titles = titles or {}
    items: dict[str, dict] = {}

    def option(c: str) -> dict:
        out = {"course": c, "title": titles.get(c, "")}
        if offered is not None:
            out["available"] = c in offered  # no section this term -> "neither" is offered, a stale pick reopens
        return out

    def add(program: str, courses: list[str], source: dict) -> None:
        courses = list(dict.fromkeys(courses))
        if len(courses) < 2 or not program:
            return
        key = f"{program}|{'+'.join(sorted(courses))}"
        item = items.setdefault(key, {
            "id": key, "program": program, "courses": courses,
            "options": [option(c) for c in courses], "sources": [],
        })
        if source not in item["sources"]:
            item["sources"].append(source)

    for c in choices:
        add(c.program, c.courses, {"file": CURRICULUM_ON_FILE if c.on_file else "Curriculum map", "sheet": c.sheet,
                                   "rows": [c.row] if c.row else [], "label": c.label})
    for sheet, run in _or_runs(or_groups):
        courses = [m.rsplit(" ", 1)[0] for g in run for m in g.members if " " in m]
        rows = sorted({r for g in run for r in g.rows})
        for prog in related_programs(alias_program(sheet)):
            if groups is not None and not any(prog in g.programs and set(g.courses) == set(courses) for g in groups):
                continue  # left out for the program: its own cell is the requirement (a warning says so)
            add(prog, courses, {"file": "Conflict Sheets", "sheet": sheet, "rows": rows,
                                "label": " / ".join(g.label for g in run)})
    return sorted(items.values(), key=lambda i: (i["program"], i["id"]))


def schedule_rows_from_refs(
    section_refs: list[tuple[str, str]], known_keys: set[str]
) -> tuple[list[tuple[str, str, str]], list[str], int]:
    """The schedule a Students tab holds, from its section cells (``parse_master_students`` → ``section_refs``).

    Returns ``(rows, unknown, duplicates)``: one ``(andrew_id, course, section_key)`` row per (student, course) in
    sheet order (the first cell wins; the course is the key's, so a "90711 A" cell in the 90707 column is a 90-711
    row), the sorted distinct keys not in ``known_keys`` (kept in the rows: the re-import step rejects them as
    "unknown section"; nothing is invented) and how many later cells repeated a (student, course). Pure.
    """
    rows: list[tuple[str, str, str]] = []
    seen: set[tuple[str, str]] = set()
    unknown: set[str] = set()
    duplicates = 0
    for aid, key in section_refs:
        course = key.rsplit(" ", 1)[0]
        if (aid, course) in seen:
            duplicates += 1
            continue
        seen.add((aid, course))
        if key not in known_keys:
            unknown.add(key)
        rows.append((aid, course, key))
    return rows, sorted(unknown), duplicates


def _source_name(source) -> str:
    """The file name of a slot's source (the browser's upload keeps it on the BytesIO), '' when unknown."""
    name = getattr(source, "name", None)
    if name:
        return Path(str(name)).name
    if isinstance(source, (str, Path)):
        return Path(source).name
    return ""


def _probe_workbook(out: SchoolBundle, key: str, source) -> bool:
    """Record one slot's visible and hidden tabs (``tabs_found`` / ``hidden_tabs``) and warn about the hidden ones.
    False, with one plain error, when the file is not an .xlsx workbook at all; the slot is then skipped."""
    label = SCHOOL_FILE_LABELS[key]
    try:
        states = sheet_visibility(source)
    except WorkbookTooLarge as exc:  # past limits.py before any sheet opened: name the slot, skip it
        out.report.errors.append(f"{label}: {exc}.")
        return False
    except Exception:  # noqa: BLE001 - whatever the reader raises for a non-workbook becomes one plain error
        out.report.errors.append(
            f"{label}: this file is not an Excel workbook (.xlsx). Save it as .xlsx and choose it again."
        )
        return False
    out.tabs_found[key] = [name for name, shown in states if shown]
    hidden = [name for name, shown in states if not shown]
    if hidden:
        out.hidden_tabs[key] = hidden
        out.report.warnings.append(f"{label}: {len(hidden)} hidden tab(s) skipped: {', '.join(hidden)}")
        if not out.tabs_found[key]:
            # the tabs are there, only hidden: say so (and skip the slot), not "no Students tab" or "tabs: none"
            out.report.errors.append(hidden_workbook_error(label, hidden))
            return False
    return True


# ---------- the exemptions cells merged: what the build uses, what Upload asks (2026-11-20, the build plan 3.1, 5.1) ----------
STUDENTS_SHEET = "Students"
MAX_QUESTION_OPTIONS = 8  # src/lib/sheet-questions.ts cleanSheetQuestions takes no more


def _sheet_label(sheet: str) -> str:
    return "Students tab" if sheet == STUDENTS_SHEET else sheet


def _rows_text(rows: list[int], cap: int = 10) -> str:
    """"row 5", "rows 5 and 9", "rows 2, 3 and 7"; capped with "and N more"."""
    from .models import and_join

    rows = sorted(set(rows))
    words = [str(r) for r in rows[:cap]] + ([f"{len(rows) - cap} more"] if len(rows) > cap else [])
    return f"{'row' if len(rows) == 1 else 'rows'} {and_join(words)}"


def requirement_components(sets) -> dict[str, frozenset[str]]:
    """course -> every course joined to it through this term's either-or sets (overlapping sets are one
    requirement: it asks more, never decides wrongly). A course in no set is not in the map."""
    parent: dict[str, str] = {}

    def find(c: str) -> str:
        while parent.setdefault(c, c) != c:
            parent[c] = parent[parent[c]]
            c = parent[c]
        return c

    for courses in sets:
        courses = list(courses)
        for c in courses[1:]:
            parent[find(c)] = find(courses[0])
        if courses:
            find(courses[0])
    members: dict[str, set[str]] = {}
    for c in list(parent):
        members.setdefault(find(c), set()).add(c)
    return {c: frozenset(members[find(c)]) for c in parent}


def _cell_requirement(cell: SheetCell, components: dict[str, frozenset[str]]) -> tuple[str, list[str]]:
    """(the requirement key, its courses) of one cell: the either-or sets holding the cell's course joined, else the
    course alone. A cell with no course at all (a tab named for no course, a cell that names none) is keyed by its tab."""
    base = [cell.course or cell.read.course] if (cell.course or cell.read.course) else \
        [c for c in cell.read.named.split(", ") if c]
    if not base:
        return f"sheet:{cell.sheet}", []
    courses: set[str] = set()
    for c in base:
        courses |= components.get(c, frozenset({c}))
    ordered = sorted(courses)
    return "+".join(ordered), ordered


def _outcome(cell: SheetCell) -> str:
    return "EXEMPT" if cell.read.kind == "exempt" else cell.read.course


def mark_course(cell: SheetCell) -> str:
    """The course a kept cell is recorded under (COURSE_MARK, and the exemption row): an exempt cell's own course, the
    one it names (review, 2026-11-21: "Exempt from 90-707" on the 90711 tab is an exemption from 90-707), else the
    cell's column or tab course, else the course it names."""
    if cell.read.kind == "exempt" and cell.read.course:
        return cell.read.course
    return cell.course or cell.read.course


def _exempt_words(cells: list[SheetCell], courses: list[str], label: str) -> str:
    """The words of the "exempt" answer (review, 2026-11-21). For a requirement of several courses they name the course
    the answer marks exempt (the first exempt cell's course, else the first cell's column or tab course, else the
    first course: sheet-questions.ts exemptCourse), since the Build page's answer for that cell then decides whether the
    student takes another of its courses. For one course, the requirement. The convert does not know each program's
    courses (a convert without a Curriculum map has none), so Upload words the answer for the student's own program
    from the checked dataset: a program that lists one course of the requirement (MS-DA and HCA list 90-777) reads
    "Exempt from <the requirement>", with no Build-page note (sheet-questions.ts exemptOptionLabel and
    exemptOptionNote)."""
    if len(courses) < 2:
        return f"Exempt from {label}"
    named = next((mark_course(c) for c in cells if c.read.kind == "exempt" and mark_course(c)), "") \
        or next((c.course for c in cells if c.course), "") or courses[0]
    return f"Exempt from {named}"


def _outcome_option(cell: SheetCell, label: str, exempt_words: str = "") -> tuple[str, str]:
    """The answer that keeps one readable cell: exempt, the course itself, or the course instead of the column's."""
    if cell.read.kind == "exempt":
        return "exempt", exempt_words or f"Exempt from {label}"
    col = cell.course
    if col and col != cell.read.course:
        return f"instead:{col}:{cell.read.course}", f"Takes {cell.read.course} instead of {col}"
    return f"takes:{cell.read.course}", f"Takes {cell.read.course}"


def _fingerprint(cells: list[SheetCell]) -> str:
    import hashlib
    import json

    parts = sorted((c.sheet, c.row, c.course, c.read.kind, _outcome(c) if c.read.kind in ("exempt", "placement") else "",
                    hashlib.sha256(c.text.encode("utf-8")).hexdigest()) for c in cells)
    return hashlib.sha256(json.dumps(parts).encode("utf-8")).hexdigest()[:16]


def _question(aid: str, key: str, courses: list[str], label: str, cells: list[SheetCell], kind: str) -> dict:
    options: list[tuple[str, str]] = []

    def add(opt: tuple[str, str]) -> None:
        if opt[0] not in {o[0] for o in options}:
            options.append(opt)

    readable = [c for c in cells if c.read.kind in ("exempt", "placement")]
    exempt_words = _exempt_words(cells, courses, label)
    if kind == "disagree":
        for c in readable:
            add(_outcome_option(c, label, exempt_words))
    else:
        if courses:
            add(("exempt", exempt_words))
            for c in courses:
                add((f"takes:{c}", f"Takes {c}"))
        for c in readable:
            add(_outcome_option(c, label, exempt_words))
        for c in cells:
            if c.read.kind == "unreadable" and c.read.why in ("other_course", "two_courses") and c.course:
                for named in (n for n in c.read.named.split(", ") if n):
                    if named not in courses:
                        add((f"instead:{c.course}:{named}", f"Takes {named} instead of {c.course}"))
        if not readable:
            add(("not_listed", "Not on the sheet (the build treats the student as not listed)"))
    return {
        "id": f"{aid}|{key}",
        "kind": kind,
        "andrew_id": aid,
        "courses": list(courses),
        "label": label,
        "cells": [{"sheet": c.sheet, "row": c.row, "course": c.course, "read": c.read.kind,
                   "value": _outcome(c) if c.read.kind in ("exempt", "placement") else "",
                   "section": c.read.section, "why": c.read.why, "named": c.read.named, "text": c.text}
                  for c in cells],
        "options": [{"id": i, "label": t} for i, t in options[:MAX_QUESTION_OPTIONS]],
        "fingerprint": _fingerprint(cells),
    }


def merge_sheet_cells(cells: list[SheetCell], sets, labels: dict[str, str] | None = None
                      ) -> tuple[dict[str, dict[str, str]], list[dict], list[dict], list[str], list[SheetCell]]:
    """Every exemptions cell of the Master sheet (the Students tab first, then the tabs in book order), merged per
    student and requirement (a term either-or set holding the cell's course, overlapping sets joined, else the course
    alone). Returns (placements as COURSE_MARK marks, exemption rows {andrew_id, course}, Upload's questions, the
    warnings, the cells kept).

    The build uses a requirement's cells only when they are clear: when any cell of it is unreadable, or two sheets
    give it different results (a disagreement), none of its cells is used (no mark, no exemption row) and Upload asks
    Erin, who picks one answer. No sheet wins on its own, and neither does the first of two rows of one tab. Two cells
    of one row in one requirement are both recorded, as before (group_state reads them in course order). ``labels``: requirement key -> the choice's label."""
    labels = labels or {}
    components = requirement_components(sets)
    by_req: dict[tuple[str, str], list[SheetCell]] = {}
    req_courses: dict[str, list[str]] = {}
    for c in cells:
        if c.read.kind == "blank":
            continue
        key, courses = _cell_requirement(c, components)
        by_req.setdefault((c.andrew_id, key), []).append(c)
        req_courses[key] = courses
    placements: dict[str, dict[str, str]] = {}
    exemption_rows: list[dict] = []
    questions: list[dict] = []
    warnings: list[str] = []
    kept: list[SheetCell] = []
    unread_rows: dict[str, list[int]] = {}
    held: set[tuple[str, str]] = set()
    report = ImportReport()
    for (aid, key), mine in by_req.items():
        courses = req_courses[key]
        label = labels.get(key) or (", ".join(courses) if courses else "a course this tab does not name")
        unreadable = [c for c in mine if c.read.kind == "unreadable"]
        # one source is one row of one tab: two columns of one row are read together (as before), while two rows of
        # one tab, like two tabs, are two sources and must agree (2026-11-20 review: the first row no longer wins)
        per_sheet: dict[tuple[str, int], set[str]] = {}
        for c in mine:
            if c.read.kind in ("exempt", "placement"):
                per_sheet.setdefault((c.sheet, c.row), set()).add(_outcome(c))
        disagree = len(per_sheet) >= 2 and len({frozenset(v) for v in per_sheet.values()}) > 1
        if unreadable or disagree:
            held.add((aid, key))
            questions.append(_question(aid, key, courses, label, mine, "unreadable" if unreadable else "disagree"))
            for c in unreadable:
                unread_rows.setdefault(c.sheet, []).append(c.row)
            if disagree and not unreadable:
                a, b = [next(c for c in mine if (c.sheet, c.row) == src and c.read.kind in ("exempt", "placement"))
                        for src in list(per_sheet)[:2]]
                warnings.append(f"{aid}: {_sheet_label(a.sheet)} row {a.row} and {_sheet_label(b.sheet)} row {b.row} "
                                f"disagree about {', '.join(courses)}. Upload asks which is right; the build uses "
                                "neither until you choose.")
    for c in cells:
        if c.read.kind not in ("exempt", "placement"):
            continue
        key, _courses = _cell_requirement(c, components)
        if (c.andrew_id, key) in held:
            continue
        kept.append(c)
        column = mark_course(c)
        where = f"master Students row {c.row}" if c.sheet == STUDENTS_SHEET else f"master [{c.sheet}] row {c.row}"
        _record_placement(placements, c.andrew_id, column, _outcome(c), report, where)
        if c.read.kind == "exempt" and placements[c.andrew_id].get(f"{COURSE_MARK}{column}") == "EXEMPT":
            exemption_rows.append({"andrew_id": c.andrew_id, "course": column})
    warnings = [f"{_sheet_label(sheet)}: {len(rows)} cell(s) could not be read ({_rows_text(rows)}). "
                "Upload asks about each one." for sheet, rows in unread_rows.items()] + warnings
    seen: set[tuple[str, str]] = set()
    exemption_rows = [r for r in exemption_rows
                      if (r["andrew_id"], r["course"]) not in seen and not seen.add((r["andrew_id"], r["course"]))]
    return placements, exemption_rows, questions, report.warnings + warnings, kept


def _choice_label(c: UnresolvedChoice) -> str:
    """A choice's name without its course list: "Statistics (90-707; 90-711; 90-777)" -> "Statistics"."""
    bare = re.sub(r"\s*\([^)]*\d{2}-?\d{3}[^)]*\)\s*$", "", c.label or "").strip()
    return bare[:60] or ", ".join(c.courses)


def hidden_workbook_error(label: str, hidden: list[str]) -> str:
    return f"{label}: every tab is hidden (tabs: {', '.join(hidden)}). Unhide a tab or choose another file."


def load_school_bundle(
    *,
    conflict_sheets=None,
    curriculum_map=None,
    room_capacity=None,
    master_sheet=None,
    placeholder_ids: bool = False,
    room_overrides: dict[str, tuple[str, int]] | None = None,
    room_sheet: list[tuple[str, int]] | None = None,
    choices_on_file: list[tuple[str, tuple[str, ...], str]] | None = None,
) -> SchoolBundle:
    """Parse whichever school workbooks are provided. Missing files are skipped. ``placeholder_ids`` reaches
    ``parse_master_students`` (a Test term's blanked Master sheet: rows without an Andrew ID get ``rowNNNN``).
    ``room_overrides`` (round 9): the room capacities edited in the app (rooms.room_overrides_from); they win over the
    room sheet's in ``apply_room_caps``.
    ``room_sheet`` (2026-11-05, the owner's upload lifecycle rule): the rooms on file for the workspace, ``[(room,
    seats)]`` (rooms.room_sheet_from), the Room capacity workbook as last uploaded in any term of the workspace. Used as
    the room sheet when no ``room_capacity`` workbook is in the slot, so a returning term converts and builds with the
    same seats without the file; a workbook in the slot wins (and replaces the rooms on file once the upload is
    saved). ``rooms_source`` on the answer says which was used.
    ``choices_on_file`` (2026-11-05, the same rule; Codex review of PR #131): the "course A or course B" choices the
    term keeps from an earlier Curriculum map, ``[(program, courses, label)]`` (webapi.choices_on_file_from). Used when
    no ``curriculum_map`` workbook is in the slot: the term's cores on file list both alternatives (validate merges
    them in as ``fallback_programs``), so without the choice the build would require both. They become this term's
    placement groups and choice items by the one rule the map's own cells follow (``_groups_from_choices``,
    ``build_choice_items``: the same item ids, so the overrides on file still apply, while a pick saved under the old
    "which default" question still does not; titles and availability from this term's sections). A map in the slot is the whole truth and they are ignored.
    Hidden tabs are skipped and named; a file that is not a workbook, or whose tabs are not what its slot expects,
    is one error naming the slot and the tabs (never a cell of the file)."""
    out = SchoolBundle()
    course_tab = pd.DataFrame()
    seminar_cores: list[dict] = []
    extra_cores: list[dict] = []
    provided = any(f is not None for f in (conflict_sheets, curriculum_map, room_capacity, master_sheet))
    if conflict_sheets is not None and not _probe_workbook(out, "conflict_sheets", conflict_sheets):
        conflict_sheets = None
    if curriculum_map is not None and not _probe_workbook(out, "curriculum_map", curriculum_map):
        curriculum_map = None
    if room_capacity is not None and not _probe_workbook(out, "room_capacity", room_capacity):
        room_capacity = None
    if master_sheet is not None and not _probe_workbook(out, "master_sheet", master_sheet):
        master_sheet = None
    tba: list[str] = []
    tabs: dict[str, str] = {}  # program -> the Conflict Sheets tab the office keeps it on (#111)
    targets: dict[str, int] = {}  # program -> core-unit target from the Curriculum map (#112)
    zero_max: list[str] = []  # courses-tab keys whose Maximum Enrollment is a typed 0
    for key, src in (("conflict_sheets", conflict_sheets), ("curriculum_map", curriculum_map),
                     ("room_capacity", room_capacity), ("master_sheet", master_sheet)):
        for text in term_hints_in_name(_source_name(src)) if src is not None else ():
            out.term_hints.append({"source": f"{SCHOOL_FILE_LABELS[key]} file name", "text": text})
    if conflict_sheets is not None:
        out.sections, out.or_groups, out.notes, out.soft_constraints, seminar_cores = parse_conflict_sheets(
            conflict_sheets, out.report, hints=out.term_hints, tba_keys=tba, tabs=tabs
        )
        for g in out.or_groups:
            if g.members:
                out.report.warnings.append(
                    f"conflict sheets [{g.sheet}] OR group {g.label!r}: {', '.join(g.members)} "
                    "(exactly one alternative; not every member is required)"
                )
    if curriculum_map is not None:
        out.programs, out.unresolved_choices = parse_curriculum_map(curriculum_map, out.report, hints=out.term_hints,
                                                                    targets=targets)
        out.unit_targets = pd.DataFrame([{"program": p, "core_unit_target": n} for p, n in targets.items()],
                                        columns=["program", "core_unit_target"])
        for c in out.unresolved_choices:
            out.report.warnings.append(
                f"curriculum [{c.program}] placement group (exactly one of {', '.join(c.courses)}): {c.label}"
            )
    elif choices_on_file:
        # 2026-11-05: no map in the slot: the choices on file are this term's curriculum choices, as the cores on file
        # are its cores (the browser sends those as validate's fallback); the Conflict Sheets' OR blocks join them below
        out.unresolved_choices = [UnresolvedChoice(program=p, label=label, courses=list(courses), on_file=True)
                                  for p, courses, label in choices_on_file]
        out.report.warnings.append(
            f"Curriculum map: no workbook in this convert; the {len(choices_on_file)} \"course A or course B\" "
            "choice(s) on file for this term were kept (drop a Curriculum map only when the core lists changed)."
        )
    on_file = list(room_sheet or [])
    if room_capacity is not None:
        out.rooms = parse_room_capacity(room_capacity, out.report)
        out.rooms_source = "workbook"
        if on_file:
            out.report.warnings.append(
                f"Room capacity: this workbook replaces the {len(on_file)} room(s) on file for the workspace once the "
                "upload is saved; later terms reuse it."
            )
    elif on_file:
        # 2026-11-05: no workbook in the slot: the rooms on file (the workbook as last uploaded in this workspace) are
        # the room sheet, so the join, the limits and the drift notice work exactly as with the file
        out.rooms = pd.DataFrame([{"room": room, "capacity": int(seats)} for room, seats in on_file],
                                 columns=["room", "capacity"])
        out.rooms_source = "on_file"
        out.report.warnings.append(
            f"Room capacity: no workbook in this convert; the {len(on_file)} room(s) on file for the workspace were "
            "used (drop a Room capacity workbook only when rooms changed; edit one on the Rooms page)."
        )
    short_names: dict[str, str] = {}
    # this term's either-or sets, from the map and the Conflict Sheets only: known before the Master is read, so the
    # exemptions cell reader can tell "exempt from 90-707" under 90-711 (one requirement) from another course
    out.placement_groups = _groups_from_choices(out.unresolved_choices, out.or_groups, out.report.warnings)
    if master_sheet is not None:
        book = workbook_rows(master_sheet)  # read once, shared by the three parsers below
        sets = [list(g.courses) for g in out.placement_groups]
        cells: list[SheetCell] = []
        parsed = parse_master_students(book, out.report, placeholder_ids=placeholder_ids, sets=sets, cells=cells)
        short_names = parsed.short_names
        out.students, extra_cores = parsed.students, parsed.extra_cores
        _tab_pl, tab_courses = parse_master_placement_tabs(book, out.report, sets=sets, cells=cells)
        course_tab = parse_master_course(book, out.report, tba_keys=tba, zero_max=zero_max)
        # 2026-11-20 (the build plan, 3.1): one merge decides what the build uses. A requirement with an unreadable
        # cell, or two tabs that disagree, gives no mark and no exemption: Upload asks (``sheet_questions``).
        # 2026-11-05: an exemption is the course the files mark EXEMPT, once; never its siblings (that freed their
        # units twice and leaked one program's OR into another). Which group it waives is read per program at Build.
        components = requirement_components(sets)
        labels = {"+".join(sorted(components.get(c.courses[0], frozenset(c.courses)))): _choice_label(c)
                  for c in out.unresolved_choices if c.courses
                  and set(components.get(c.courses[0], frozenset(c.courses))) == set(c.courses)}
        out.placements, ex_rows, out.sheet_questions, merge_warnings, kept = merge_sheet_cells(cells, sets, labels)
        # 2026-11-20 (the build plan 4): the preferences tabs, read with the same cell reader; checked below once the
        # section keys are known
        from .preferences import check_preferences, parse_preference_tabs

        pref_rows, out.preference_tabs_not_read, out.preference_tabs = parse_preference_tabs(book, sets)
        held_pairs = {(q["andrew_id"], q["id"].split("|", 1)[1]) for q in out.sheet_questions}
        pref_kept = list(kept)  # `kept` is reused below for each student's marks
        out.report.warnings.extend(merge_warnings)
        out.exemptions = pd.DataFrame(ex_rows, columns=["andrew_id", "course"])
        missing_exempt_tabs = sorted({mark_course(c) for c in kept if c.sheet == STUDENTS_SHEET and c.read.kind == "exempt"}
                                     - tab_courses)
        if missing_exempt_tabs:
            out.report.warnings.append(
                "EXEMPT cells for courses with no exemption tab: " + ", ".join(missing_exempt_tabs)
            )
    if not course_tab.empty:
        out.sections = merge_course_onto_conflict(out.sections, course_tab, out.report)
        if out.sections.empty:
            out.sections = course_tab
        by_key = course_tab.groupby(["course", "section"], dropna=False).size()
        multi = int((by_key > 1).sum())
        if multi:
            out.report.warnings.append(
                f"courses tab: {multi} section(s) meet more than once "
                f"({int(len(course_tab))} offering rows, {int(len(by_key))} distinct sections). "
                "Conflict checks use every meeting."
            )
    if not out.rooms.empty or (not out.sections.empty and "room" in out.sections.columns):
        out.sections = apply_room_caps(out.sections, out.rooms, out.report, zero_max=zero_max, overrides=room_overrides,
                                       drift=out.room_drift)
    # the office's short name per course, from the Students tab's headers ("DB", "ML"): Ask reads it as a nickname
    if short_names and not out.sections.empty and "course" in out.sections.columns:
        out.sections = out.sections.copy()
        out.sections["short_name"] = out.sections["course"].map(lambda c: short_names.get(str(c), ""))
    # The programs another file names (Curriculum map banners, Conflict Sheets tabs). The Students tab's own seminar
    # cores are left out: a code its students carry is not "named in the files", so it cannot make itself exact.
    named_programs: list[str] = [c["program"] for c in seminar_cores]
    if not out.programs.empty and "program" in out.programs.columns:
        named_programs.extend(str(p) for p in out.programs["program"].unique())
    extras = pd.DataFrame(seminar_cores + extra_cores, columns=["program", "course"])
    if not extras.empty:
        out.programs = (
            pd.concat([out.programs, extras], ignore_index=True).drop_duplicates()
            if not out.programs.empty else extras.drop_duplicates()
        )
    if not out.programs.empty and "program" in out.programs.columns:
        # The office's tab per program rides on programs.csv ("" when no Conflict Sheets tab named it); added before the
        # program-map remap below so the column stays with its row when a program is renamed.
        out.programs = out.programs.copy()
        out.programs["sheet"] = out.programs["program"].map(lambda p: tabs.get(str(p), ""))
    # a cell that names the column's own course matters only for a course in one of this term's groups (it is the pick);
    # otherwise the section placement already says it, so it is not stored (keeps the dataset small)
    in_groups = {c for g in out.placement_groups for c in g.courses}
    for aid in list(out.placements):
        kept = {k: v for k, v in out.placements[aid].items()
                if not k.startswith(COURSE_MARK) or v == "EXEMPT" or v != k[len(COURSE_MARK):]
                or k[len(COURSE_MARK):] in in_groups}
        if kept:
            out.placements[aid] = kept
        else:
            del out.placements[aid]
    titles = {}
    offered: set[str] | None = None
    if not out.sections.empty and {"course", "title"} <= set(out.sections.columns):
        offered = set()
        for r in out.sections.itertuples():
            offered.add(str(r.course))
            if getattr(r, "title", "") and r.course not in titles:
                titles[str(r.course)] = str(r.title)
    out.choice_items = build_choice_items(out.unresolved_choices, out.or_groups, titles, offered, out.placement_groups)
    out.tba_sections = sorted(set(tba))  # the courses tab's and the Conflict Sheets' TBA keys, with or without a Master
    if master_sheet is not None:
        known_keys: set[str] = set()
        if not out.sections.empty:
            known_keys = {
                f"{r.course} {r.section}"
                for r in out.sections.itertuples()
                if getattr(r, "course", None) and getattr(r, "section", None)
            }
        out.schedule_rows, out.schedule_unknown, out.schedule_duplicates = schedule_rows_from_refs(
            parsed.section_refs, known_keys
        )
        ids = set(out.students["andrew_id"]) if "andrew_id" in out.students.columns else set()
        for key in out.schedule_unknown:
            if key in out.tba_sections:
                out.report.warnings.append(
                    f"unknown section {key} (student placement; the sheets list it as TBA, no meeting time; not invented)"
                )
            else:
                out.report.warnings.append(f"unknown section {key} (student placement; not invented)")
        if out.schedule_duplicates:
            out.report.warnings.append(
                f"master sheet: {out.schedule_duplicates} section cell(s) name a course the same student already "
                "had a section for; the first cell was kept"
            )
        detailed = guess_program_map_detailed(parsed.raw_tracks, list(dict.fromkeys(named_programs)))
        prog_map = {k: program for k, (program, _confidence) in detailed.items()}
        out.program_map = prog_map
        out.program_map_confidence = {k: confidence for k, (_program, confidence) in detailed.items()}
        out.unknown_tracks = [k for k, (program, _confidence) in detailed.items() if not program]
        # Everything that is not an exact match is shown for confirmation (guessed and unknown alike).
        out.guessed_tracks = [k for k, (_program, confidence) in detailed.items() if confidence != CONFIDENCE_EXACT]
        # review (2026-11-21): each student's program as the mapping reads it now, so a preference of a student marked
        # exempt from one course of their own program's either-or cell is kept for "Just the named course"
        program_of = {}
        if {"andrew_id", "program"} <= set(out.students.columns):
            program_of = {str(a): prog_map.get(str(p), "") or str(p)
                          for a, p in zip(out.students["andrew_id"], out.students["program"])}
        out.preferences, out.preference_notes = check_preferences(pref_rows, pref_kept, held_pairs, components, labels,
                                                                  ids, known_keys, program_of, out.placement_groups)
        if not out.programs.empty and "program" in out.programs.columns and prog_map:
            out.programs = out.programs.copy()
            out.programs["program"] = out.programs["program"].map(lambda p: prog_map.get(str(p), "") or p)
            if not out.unit_targets.empty:
                out.unit_targets = out.unit_targets.copy()
                out.unit_targets["program"] = out.unit_targets["program"].map(lambda p: prog_map.get(str(p), "") or p)
        # `track`: the code as uploaded when the mapping changes it (shown in exports as "track (as uploaded)");
        # empty when the program keeps the code. Added last so the earlier columns keep their names.
        out.students = out.students.copy()
        out.students["track"] = out.students["program"].map(
            lambda p: str(p) if (prog_map.get(str(p)) or str(p)) != str(p) else ""
        )
        if not out.students.empty:
            mapped = out.students["program"].map(lambda p: prog_map.get(str(p), "") or p)
            counts = mapped.groupby(mapped).size().to_dict()
            out.students_by_program = {str(k): int(v) for k, v in counts.items()}
    out.warning_groups = group_warnings(out.report.errors, out.report.warnings)
    if not provided:
        out.report.errors.append("school bundle: provide at least one workbook")
    return out


def _rows_named(hits: list[str], cap: int = 10) -> str:
    """The row numbers the hits name ("master sheet row 7: ..."), in order, capped with "and N more"."""
    rows = [m.group(1) for h in hits for m in [re.search(r"\brow (\d+)", h)] if m]
    if len(rows) <= cap:
        return ", ".join(rows)
    return f"{', '.join(rows[:cap])} and {len(rows) - cap} more"


def _count_in(hits: list[str]) -> int:
    """Sum of the leading counts of count warnings ("3 Andrew ID(s) were ...", "master sheet: 2 ...")."""
    total = 0
    for h in hits:
        m = re.search(r"(?:^|: )(\d+) ", h)
        total += int(m.group(1)) if m else 1
    return total


def _unread_count(hits: list[str]) -> int:
    """Sum of the counts in merge_sheet_cells' lines ("90711 exemptions: 3 cell(s) could not be read ...")."""
    return sum(int(m.group(1)) for h in hits for m in [re.search(r": (\d+) cell\(s\) could not be read", h)] if m)


# Groups that block Build in the browser: rows left out, or a file that is not what its slot expects.
ERROR_LEVEL_GROUPS = frozenset({"error", "missing_program"})


def group_warnings(errors: list[str], warnings: list[str]) -> list[dict]:
    """Plain-English warning groups with counts for the Upload summary. Every group carries a ``level``:
    "error" for the Errors group and for student rows left out (``missing_program``), "warn" otherwise."""
    rules = (
        ("placeholder_ids", "Placeholder IDs", re.compile(r"placeholder IDs", re.I),
         lambda hits: hits[0] if hits else "Rows without an Andrew ID were given placeholder IDs (Test term only)."),
        ("missing_program", "Rows without a program", re.compile(r"no program / track; row left out|missing program / track"),
         lambda hits: f"{len(hits)} student rows have no program/track and were left out (rows {_rows_named(hits)})"),
        ("unknown_section", "Unknown section", re.compile(r"unknown section", re.I),
         lambda hits: f"{len(hits)} placement(s) name a section that is not on the courses tab "
                      f"(e.g. {hits[0].split('unknown section ', 1)[-1].split(' (', 1)[0] if hits else '?'}). "
                      "It was not invented."
                      + (f" {sum('as TBA' in h for h in hits)} of them are TBA on the sheets (no meeting time)."
                         if any("as TBA" in h for h in hits) else "")),
        ("unreadable_cell", "Cells not read", re.compile(r"could not be read \(rows?"),
         lambda hits: f"{_unread_count(hits)} cell(s) on the Master sheet could not be read. Upload lists each one by tab, "
                      "row and student under Questions about the exemptions sheet."),
        ("sheet_disagree", "Tabs that disagree", re.compile(r"disagree about"),
         lambda hits: f"{len(hits)} student(s) have cells on two tabs that disagree. Upload asks which is right for "
                      "each; the build uses neither until you choose."),
        ("exempt_not_core", "Exemption not a core requirement", re.compile(r"not a core requirement", re.I),
         lambda hits: f"{len(hits)} exemption(s) are not a core requirement of that student's program."),
        ("unmapped_program", "Unmapped program code", re.compile(r"unmapped|not in the alias list|unmapped program", re.I),
         lambda hits: f"{len(hits)} program code(s) need a mapping. Map them on Upload; nothing was guessed silently."),
        ("email_ids", "Email addresses as Andrew IDs", re.compile(r"were email addresses"),
         lambda hits: f"{_count_in(hits)} Andrew ID(s) were email addresses; the part before @ was kept."),
        ("multi_meeting", "Sections with more than one meeting", re.compile(r"meet more than once", re.I),
         lambda hits: hits[0] if hits else "Some sections meet more than once. Conflict checks use every meeting."),
        ("exempt_no_tab", "EXEMPT with no exemption tab", re.compile(r"no exemption tab", re.I),
         lambda hits: hits[0] if hits else "EXEMPT cells for courses that have no exemption tab."),
        ("missing_over_under", "Computed over/under", re.compile(r"over/under", re.I),
         lambda hits: hits[0] if hits else "Computed over/under from enrollment vs capacity."),
        ("room_skipped", "Room row skipped", re.compile(r"room capacity row|no usable seat", re.I),
         lambda hits: f"{len(hits)} room row(s) skipped (blank, not a number, or no usable seat count)."),
        ("room_smaller", "Room smaller than the max", re.compile(r"seats are the limit|have a max larger than their room"),
         lambda hits: hits[0] if hits and "have a max larger" in hits[0]
         else f"{len(hits)} section(s) have a max larger than their room. The room's seats are the limit; check the room."),
        ("room_drift", "Saved room capacity differs from the files", re.compile(r"your saved capacity is"),
         lambda hits: hits[0] if len(hits) == 1 else
         f"{len(hits)} rooms have a capacity saved in the app (Rooms page) that the files disagree with; "
         "the saved numbers were kept."),
        ("no_max_room", "No Maximum Enrollment", re.compile(r"has no Maximum Enrollment; using the room"),
         lambda hits: f"{len(hits)} section(s) have no Maximum Enrollment; the room's seats are the limit."),
        ("zero_max", "Maximum Enrollment of 0", re.compile(r"has a Maximum Enrollment of 0"),
         lambda hits: hits[0] if len(hits) == 1 else
         f"{len(hits)} section(s) have a Maximum Enrollment of 0; kept as typed, not replaced by the room's seats. "
         "Build reads 0 as no max."),
        ("hidden_tabs", "Hidden tabs skipped", re.compile(r"hidden tab\(s\) skipped"),
         lambda hits: f"{_count_in(hits)} hidden tab(s) skipped; a tab the office hid is not read."),
        ("curriculum_heading", "Program heading not recognised", re.compile(r"program heading was not recognised"),
         lambda hits: hits[0] if len(hits) == 1 else
         f"{len(hits)} program headings on the Curriculum map were not recognised; their courses were not read."),
        # one line per program and repeated cell (_groups_from_choices), so the count is the repeated cells per program:
        # a cell under a heading for two programs (AIM and AIM-16) is one line, and one count, for each of them
        ("either_or_repeat", "Either-or requirement listed twice", re.compile(re.escape(SAME_COURSES_AGAIN)),
         lambda hits: ("1 cell on the Curriculum map lists the courses of an either-or requirement its program already "
                       "has, in another order" if len(hits) == 1 else
                       f"{len(hits)} cells on the Curriculum map list the courses of an either-or requirement their "
                       "program already has, in another order (a cell read for two programs is counted once for each)")
         + ". The order listed first is used. List each requirement once, in the order you mean, and convert again."),
        ("empty_sheet", "Empty sheet", re.compile(r"is empty|no .* rows parsed", re.I),
         lambda hits: f"{len(hits)} empty or unreadable sheet(s)."),
        ("missing_tab", "Missing tab", re.compile(r"no Students tab|no courses tab", re.I),
         lambda hits: hits[0] if hits else "A required tab is missing."),
        ("duplicate_id", "Duplicate Andrew ID", re.compile(r"duplicate Andrew ID", re.I),
         lambda hits: f"{len(hits)} duplicate Andrew ID(s). The first row was kept."),
        ("time_disagreement", "Master and Conflict Sheets disagree on a time", re.compile(re.escape(TIME_DISAGREES)),
         lambda hits: f"{len(hits)} section(s) have a different meeting time on the Master sheet than on the Conflict "
                      "Sheets. Students are checked against the time named as used; correct the other sheet if it "
                      "is the right one."),
        ("tba", "Meeting time TBA", re.compile(r"\bis TBA\b|\bTBA meeting\b", re.I),
         lambda hits: f"{len(hits)} offering(s) are TBA on the sheets: kept with no meeting time, so students can be "
                      "placed in them, and their times show as TBA until the sheet gives one."),
    )
    used = [False] * len(warnings)
    groups: list[dict] = []
    if errors:
        groups.append({
            "type": "error",
            "label": "Errors",
            "count": len(errors),
            "examples": errors[:8],
            "message": f"{len(errors)} error(s) that block using this file as-is.",
            "level": "error",
        })
    for typ, label, pat, fmt in rules:
        members = [i for i, w in enumerate(warnings) if pat.search(w)]
        hits = [warnings[i] for i in members]
        for i in members:
            used[i] = True
        if hits:
            groups.append({
                "type": typ,
                "label": label,
                "count": len(hits),
                "examples": hits[:5],
                "message": fmt(hits),
                "level": "error" if typ in ERROR_LEVEL_GROUPS else "warn",
                # 2026-11-20: the indexes in ``warnings`` of the group's lines, so Upload can fold the lines about
                # classes no program uses (src/lib/warning-fold.ts) and say how many of the group are left
                "members": members,
            })
    rest = [i for i, _w in enumerate(warnings) if not used[i]]
    leftover = [warnings[i] for i in rest]
    if leftover:
        groups.append({
            "type": "other",
            "label": "Other notes",
            "count": len(leftover),
            "examples": leftover[:8],
            "message": f"{len(leftover)} other note(s).",
            "level": "warn",
            "members": rest,
        })
    return groups


def write_bundle_csvs(bundle: SchoolBundle, folder: str | Path) -> list[Path]:
    import json

    raw = str(folder)
    if "\x00" in raw or ".." in Path(raw).parts:
        raise ValueError("output folder path must not contain '..' or NUL")
    folder = Path(raw).expanduser().resolve()
    folder.mkdir(parents=True, exist_ok=True)
    written = []
    if not bundle.sections.empty:
        keep = [c for c in ("course", "section", "title", "short_name", "units", "days", "start", "end", "mini",
                            "capacity", "max_enrollment", "enrolled", "room", "room_capacity")
                if c in bundle.sections.columns]
        p = folder / "sections.csv"
        bundle.sections[keep].to_csv(p, index=False)
        written.append(p)
    if not bundle.programs.empty:
        p = folder / "programs.csv"
        bundle.programs.to_csv(p, index=False)
        written.append(p)
    if not bundle.unit_targets.empty:  # #112: load_folder reads it as the program-settings table
        p = folder / "program_settings.csv"
        bundle.unit_targets.to_csv(p, index=False)
        written.append(p)
    if not bundle.rooms.empty:
        p = folder / "room_capacity.csv"
        bundle.rooms.to_csv(p, index=False)
        written.append(p)
    if not bundle.students.empty:
        p = folder / "students.csv"
        stu = bundle.students
        if bundle.program_map:
            stu = stu.copy()
            stu["program"] = stu["program"].map(lambda x: bundle.program_map.get(str(x), "") or x)
        stu.to_csv(p, index=False)
        written.append(p)
    if not bundle.exemptions.empty:
        p = folder / "exemptions.csv"
        bundle.exemptions.to_csv(p, index=False)
        written.append(p)
    meta = {
        "summary": bundle.summary(),
        "unresolved_choices": [c.__dict__ for c in bundle.unresolved_choices],
        "or_groups": [g.__dict__ for g in bundle.or_groups],
        "placements": bundle.placements,
        "placement_groups": [{"id": g.id, "courses": list(g.courses), "programs": list(g.programs)} for g in bundle.placement_groups],
        "soft_constraints": [c.__dict__ for c in bundle.soft_constraints],
        "notes": bundle.notes,
        "exemption_tab_format": EXEMPTION_TAB_NOTE,
        "preferences": bundle.preferences,
    }
    mp = folder / "school_bundle_meta.json"
    mp.write_text(json.dumps(meta, indent=2))
    written.append(mp)
    return written
