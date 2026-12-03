"""Importers for the spreadsheets the scheduling office already uses.

Each loader accepts a path or a file-like object (e.g. a Streamlit upload),
in CSV or XLSX, tolerates common column-name variants, and records problems
in an ``ImportReport`` instead of crashing on the first bad row.
"""
from __future__ import annotations

import csv
import difflib
import io
import os
import re
import zipfile
from collections import Counter
from dataclasses import dataclass, field, replace
from pathlib import Path

import pandas as pd

from .models import COURSE_MARK, NO_ROOM, Dataset, Meeting, Program, Section, Student
from .rooms import MAX_ENROLLMENT_MAX, normalize_room, section_limit
from .privacy import PII_COLUMNS
from .timeparse import mini_note, mini_of, parse_days, parse_time
from .limits import MAX_UNZIPPED_BYTES, MAX_XLSX_COLUMNS, MAX_XLSX_ROWS  # noqa: F401  (tests patch ingest.MAX_XLSX_ROWS)
from .xlsx import calamine_cell as _calamine_cell, sheet_rows  # noqa: F401  (the alias is what the tests pin)

ANDREW_ID_RE = re.compile(r"^[a-z][a-z0-9]{1,15}$")

SECTION_ALIASES = {
    "course": ["course", "course_number", "course_no", "course_num", "course_id", "crs", "course_code", "catalog_nbr",
               "catalog_number"],
    "section": ["section", "sec", "section_id", "section_code"],
    "title": ["title", "course_title", "course_name", "name", "class_descr", "descr"],
    # the office's short name for the course ("DB", "ML"; the school bundle writes it from the Students tab's headers)
    "short_name": ["short_name", "short", "nickname", "abbreviation", "abbrev"],
    "units": ["units", "credits", "credit_units", "unit"],
    "days": ["days", "day", "meeting_days", "mtg_days"],
    "start": ["start", "start_time", "begin", "begin_time", "time_start", "mtg_start"],
    "end": ["end", "end_time", "stop", "stop_time", "time_end", "mtg_end"],
    "time": ["time", "times", "meeting_time", "time_range"],
    "mini": ["mini", "session", "term_mini", "half", "mini_session"],
    # `capacity` is the max: the Maximum Enrollment names come first, and no room column is one of them, so a sheet with
    # both reads the max here and the room below. load_sections makes the limit the smaller of the two (round 9); a
    # sheet with only a Room Capacity (or Seats) column uses the room, row by row. The school bundle's sections CSV
    # has the typed `max_enrollment`, the files' `room_capacity` and its own `section_limit` (field `limit`).
    "capacity": ["max_enrollment", "maximum_enrollment", "max_enrolment", "maximum_enrolment", "max_enroll", "max_enrl",
                 "enrl_cap", "enrollment_cap", "enrolment_cap", "enrollment_limit", "class_capacity", "capacity", "cap"],
    # `room_capacity` is the room's seats (the school bundle writes it next to `capacity`).
    "room_capacity": ["room_capacity", "room_seats", "room_cap", "seats"],
    # round 9: the convert's own limit (webapi._sections_csv), with the room capacities edited in the app applied;
    # without it the limit is the smaller of the max and the room's seats
    "limit": ["section_limit"],
    "room": ["room", "building_room", "room_number"],
    "enrolled": ["enrolled", "enrollment", "current_enrollment", "enr", "existing_enrollment", "enrolled_other",
                 "tot_enrl"],
}
STUDENT_ALIASES = {
    "andrew_id": ["andrew_id", "andrewid", "andrew", "id", "student_id", "user_id", "email", "andrew_email"],
    "program": ["program", "program_code", "track", "plan", "academic_program", "program_track",
                "degree_program_track_code", "track_code", "program_track_code"],
    # The code as uploaded when the program mapping changed it (the school bundle's `track` column); never a rule.
    "track": ["track", "track_code", "degree_program_track_code", "track_as_uploaded"],
    "name": ["name", "student_name", "full_name", "legal_name"],
    "first": ["first", "first_name", "given_name"],
    "last": ["last", "last_name", "surname", "family_name"],
}
EXEMPTION_ALIASES = {
    "andrew_id": STUDENT_ALIASES["andrew_id"],
    "course": ["course", "course_exempted", "exempted_course", "exemption", "course_number", "exempt_course"],
}
PROGRAM_ALIASES = {
    "program": STUDENT_ALIASES["program"],
    "course": ["course", "core_course", "required_course", "course_number"],
    "sheet": ["sheet", "tab", "conflict_sheets_tab"],  # #111: the office's Conflict Sheets tab (optional)
}
SETTINGS_ALIASES = {
    "program": STUDENT_ALIASES["program"],
    "core_unit_target": ["core_unit_target", "core_units", "unit_target", "target_units"],
    "elective_units": ["elective_units", "elective", "elective_buffer"],
    "advisor_emails": ["advisor_emails", "advisors", "advisor_email", "advisor"],
    "director_emails": ["director_emails", "directors", "director_email", "program_director"],
}
# Columns found in S3 / Tableau exports that the scheduler never needs (never fuzzy-matched to a field).
IGNORED_COLUMNS = ("facility_id", "room", "bldg", "instructor", "class_nbr", "component")
# Columns _derive_columns builds, and the export columns they are built from.
DERIVED_SOURCES = {
    "course": ("subject", "catalog_nbr", "catalog_number"),
    "days": ("mtg_pattern", "meeting_pattern"),
    "time": ("mtg_pattern", "meeting_pattern"),
}


# 2026-11-20 (the owner: Erin does not need notes about classes no program uses): the kinds of warning line that are
# about one section's own inventory and nothing else. Only these lines may be folded on Upload and Results, and only
# when the class is not one the programs use (src/lib/warning-fold.ts). Every other line always shows.
INVENTORY_KINDS = ("tba", "units", "room_unknown", "no_meeting")


@dataclass
class ImportReport:
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    # The warning lines the converter marks as about one section's inventory: {message, kind, section, room, sections}.
    # ``message`` is the line exactly as it is in ``warnings``. Written only by ``inventory_note``.
    inventory: list[dict] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.errors

    def merge(self, other: "ImportReport") -> None:
        self.errors += other.errors
        self.warnings += other.warnings
        self.inventory += other.inventory

    def inventory_note(self, message: str, kind: str, *, section: str = "", room: str = "",
                       sections: list[str] | tuple[str, ...] = ()) -> None:
        """Add a warning line and mark it as about one section's inventory (INVENTORY_KINDS). ``section`` is the
        section key the line names; for "room_unknown", ``room`` and the keys of the sections that name the room."""
        if kind not in INVENTORY_KINDS:
            raise ValueError(f"not an inventory kind: {kind}")
        self.warnings.append(message)
        self.inventory.append({"message": message, "kind": kind, "section": section, "room": room,
                               "sections": list(sections)})


def _norm_header(h) -> str:
    return re.sub(r"[^a-z0-9]+", "_", str(h).strip().lower()).strip("_")


def _txt(val) -> str:
    """Cell -> trimmed text ('' for blanks; 703.0 -> '703')."""
    if val is None or (isinstance(val, float) and pd.isna(val)):
        return ""
    if isinstance(val, float) and val.is_integer():
        return str(int(val))
    return str(val).strip()


def _derive_columns(df: pd.DataFrame) -> pd.DataFrame:
    """Build `course` from Subject + Catalog Nbr and `days` + `time` from Mtg Pattern (S3 / Tableau exports)."""
    catalog = next((c for c in ("catalog_nbr", "catalog_number") if c in df.columns), None)
    if "course" not in df.columns and catalog:
        subject = df["subject"].map(_txt) if "subject" in df.columns else pd.Series("", index=df.index)
        df["course"] = [n if len(re.sub(r"\D", "", n)) == 5 else f"{s}{n}" for s, n in zip(subject, df[catalog].map(_txt))]
    pattern = next((c for c in ("mtg_pattern", "meeting_pattern") if c in df.columns), None)
    if pattern and "days" not in df.columns and "time" not in df.columns:  # "TR 9:30AM-10:50AM"
        parts = df[pattern].map(_txt).str.extract(r"^\s*(\D*?)\s*(\d.*)?$")
        df["days"], df["time"] = parts[0].fillna(""), parts[1].fillna("")
    return df


def _spreadsheet_path(source) -> str:
    path = os.fsdecode(source)
    if "\x00" in path or ".." in path.replace("\\", "/").split("/"):
        raise ValueError("Spreadsheet path must not contain null bytes or parent-directory segments")
    return path


def read_table(source, sheet=0, derive: bool = True, normalize_headers: bool = True) -> pd.DataFrame:
    """Read CSV/XLSX from a path, uploaded file or DataFrame into a DataFrame with normalised headers.

    The index stays the 0-based data-row number, so spreadsheet row = index + 2 even after rows are dropped.
    """
    if isinstance(source, pd.DataFrame):
        df = source.copy()
    else:
        if not hasattr(source, "read"):
            source = _spreadsheet_path(source)
        name = str(getattr(source, "name", str(source))).lower()
        if name.endswith((".xlsx", ".xlsm")) or _is_zip(source):
            df = _read_xlsx(source, sheet)  # xlsx.check_workbook first, whatever the name says
        elif name.endswith(".xls"):
            raise ValueError("spreadsheet is an old .xls workbook; save it as .xlsx and try again")
        else:
            df = _read_csv(source)
        names = [_norm_header(c) for c in df.columns] if normalize_headers else list(df.columns)
        seen = set()
        columns = []
        for i, name in enumerate(names):
            if not normalize_headers:
                columns.append(name)
                continue
            column = name if name not in seen else f"{name}_{i + 1}"
            while column in seen:
                column += "_"
            seen.add(column)
            columns.append(column)
        df.columns = columns
        df = df.dropna(how="all")
    return _derive_columns(df) if derive else df


ZIP_MAGIC = (b"PK\x03\x04", b"PK\x05\x06")  # a zip's first local header, or an empty zip's end record


def _is_zip(source) -> bool:
    """Round 2 audit (F), 2026-10-31: the readers take the format from the bytes, not the name (pandas' calamine engine
    read an .xlsx renamed .xls with no workbook check at all), so anything that starts with the zip magic, or that a
    zip reader would open, goes through _read_xlsx and xlsx.check_workbook. A text stream is never a zip."""
    if not hasattr(source, "read"):
        try:
            with open(source, "rb") as f:
                return f.read(4) in ZIP_MAGIC or zipfile.is_zipfile(f)
        except (OSError, TypeError, ValueError):
            return False
    pos = source.tell()
    try:
        head = source.read(4)
        return isinstance(head, bytes) and (head in ZIP_MAGIC or zipfile.is_zipfile(source))
    finally:
        source.seek(pos)


def _read_csv(source) -> pd.DataFrame:
    """Bound complete logical CSV records before constructing a DataFrame, including multiline headers."""
    owned = not hasattr(source, "read")
    if owned:
        stream = open(_spreadsheet_path(source), "rb")
    else:
        stream = source
    pos = stream.tell()
    binary = isinstance(stream.read(0), bytes)
    text = io.TextIOWrapper(stream, encoding="utf-8-sig", newline="") if binary else stream
    try:
        header = None
        rows = []
        for row in csv.reader(text, strict=True):
            if not row or (len(row) == 1 and not row[0].strip()):
                continue
            if len(row) > MAX_XLSX_COLUMNS:
                raise ValueError(f"spreadsheet has more than {MAX_XLSX_COLUMNS} columns")
            if header is None:
                header = row
                header[0] = header[0].removeprefix("\ufeff")
                continue
            if len(row) > len(header):
                raise ValueError("CSV row has more fields than its header")
            if len(rows) >= MAX_XLSX_ROWS:
                raise ValueError(f"spreadsheet has more than {MAX_XLSX_ROWS} rows")
            rows.append(row + [""] * (len(header) - len(row)))
        if header is None:
            raise pd.errors.EmptyDataError("No columns to parse from file")
        return pd.DataFrame(rows, columns=header, dtype=object)
    finally:
        if binary:
            text.detach()
        if owned:
            stream.close()
        else:
            stream.seek(pos)


def _xlsx_rows(source, sheet) -> list[list]:
    """The sheet's cells row by row (python-calamine, else openpyxl: scheduler/xlsx.py), capped at the limits above."""
    return sheet_rows(source, sheet, max_rows=MAX_XLSX_ROWS + 2, max_cols=MAX_XLSX_COLUMNS)


def _read_xlsx(source, sheet) -> pd.DataFrame:
    """One sheet of an .xlsx as object columns, like pd.read_excel, but with bounded memory and time (the zip and
    cell-coordinate checks run inside sheet_rows: xlsx.check_workbook)."""
    rows = _xlsx_rows(source, sheet)
    while rows and all(v is None for v in rows[-1]):
        rows.pop()
    if len(rows) > MAX_XLSX_ROWS + 1:
        raise ValueError(f"spreadsheet has more than {MAX_XLSX_ROWS} rows")
    header = list(rows[0]) if rows else []
    df = pd.DataFrame(rows[1:], columns=[h if h is not None else f"Unnamed: {i}" for i, h in enumerate(header)],
                      dtype=object)
    # drop the padding: columns with no header and no data
    return df.loc[:, [h is not None or df.iloc[:, i].notna().any() for i, h in enumerate(header)]]


# Round 9: the convert's `section_limit` column is read only under its own name: "Section Title" or "Section Time" is
# close enough for difflib, and a limit read from a title would be a wrong number.
# #111: a look-alike header must never be guessed into a program's Conflict Sheets tab name either.
EXACT_ONLY_FIELDS = frozenset({"limit", "sheet"})


def suggest_mapping(columns, aliases: dict[str, list[str]], derived=()) -> dict[str, dict]:
    """field -> {"column", "match"}: exact alias -> "auto" ("derived" if _derive_columns built it);
    difflib close match >= 0.75 -> "confirm"; nothing -> "missing" (column None)."""
    columns = list(columns)
    out: dict[str, dict] = {}
    used: set[str] = set()
    for fld, names in aliases.items():
        col = next((n for n in names if n in columns), None)
        if col:
            out[fld] = {"column": col, "match": "derived" if col in derived else "auto"}
            used.add(col)
    for fld, names in aliases.items():
        if fld in out:
            continue
        if fld in EXACT_ONLY_FIELDS:  # never guessed from a look-alike header
            out[fld] = {"column": None, "match": "missing"}
            continue
        free = [c for c in columns if c not in used and c not in IGNORED_COLUMNS and c not in PII_COLUMNS]
        close = [m for n in names for m in difflib.get_close_matches(n, free, n=1, cutoff=0.75)]
        out[fld] = {"column": close[0], "match": "confirm"} if close else {"column": None, "match": "missing"}
        used.update(close[:1])
    return out


def _resolve(df: pd.DataFrame, aliases: dict[str, list[str]], mapping: dict[str, str] | None = None) -> dict[str, str]:
    """field -> column. A `mapping` (field -> column, "" = unmapped) replaces auto-detection."""
    if mapping is not None:
        return {f: c for f, c in mapping.items() if f in aliases and c and c in df.columns}
    return {f: m["column"] for f, m in suggest_mapping(df.columns, aliases).items() if m["column"]}


def _cell(row, cols, key, default=""):
    col = cols.get(key)
    if col is None:
        return default
    val = row[col]
    if val is None or (isinstance(val, float) and pd.isna(val)):
        return default
    return val if not isinstance(val, str) else val.strip()


def normalize_course(raw) -> str:
    """'95703' / '95-703' / '95 703' -> '95-703'."""
    text = str(raw).strip().upper()
    digits = re.sub(r"\D", "", text)
    if len(digits) == 5 and re.fullmatch(r"[\d\s\-]+", text):
        return f"{digits[:2]}-{digits[2:]}"
    return text


def normalize_andrew_id(raw) -> str:
    text = str(raw).strip().lower()
    return text.split("@", 1)[0]


_NAME_SUFFIXES = frozenset({"JR", "SR", "II", "III", "IV", "PHD", "MD", "ESQ"})


def _is_name_suffix(word: str) -> bool:
    """``Jr.``, ``SR``, ``III``, ``Ph.D.``, ``M.D.``, ``Esq.``: a suffix or degree, periods ignored."""
    return word.replace(".", "").strip().upper() in _NAME_SUFFIXES


def swap_last_first(name) -> str:
    """``Doe, Jane`` -> ``Jane Doe``: exactly one comma and two short name-like parts (no digits, at most four words
    each). Anything else is returned as it was, so a note with a comma in it is not rearranged. A suffix or degree
    stays last: ``Smith, John Jr.`` -> ``John Smith Jr.`` and ``Doe, Jr., John`` -> ``John Doe Jr.``; a name already
    in ``First Last, Jr.`` order is left as it is."""
    text = str(name or "").strip()
    if any(ch.isdigit() for ch in text):
        return text
    parts = [part.strip() for part in text.split(",")]
    if len(parts) == 3 and _is_name_suffix(parts[1]) and parts[0] and parts[2]:
        parts, suffix = [parts[0], parts[2]], parts[1]  # "Last, Suffix, First"
    elif len(parts) == 2:
        suffix = ""
    else:
        return text
    last, first = parts
    if not last or not first or _is_name_suffix(first):  # "John Smith, Jr." is already First Last
        return text
    if len(last.split()) > 4 or len(first.split()) > 4:
        return text
    words = first.split()
    if not suffix and len(words) > 1 and _is_name_suffix(words[-1]):  # "Smith, John Jr."
        first, suffix = " ".join(words[:-1]), words[-1]
    return " ".join(p for p in (first, last, suffix) if p)


def _int(val, default=0) -> int:
    if val in ("", None):
        return default
    return int(float(val))


def seat_count(val) -> int | None:
    """A max / enrolled cell: a whole number (" 35 " included) or None for anything else (blank, text, a range such
    as "30-35", a negative). None means unknown; it is never silently treated as 0 seats."""
    text = str(val).replace("\xa0", " ").strip() if val is not None else ""
    if not text or text.lower() in ("nan", "none"):
        return None
    try:
        n = float(text)
    except ValueError:
        return None
    if n < 0 or n != int(n):
        return None
    return int(n)


def load_sections(source, report: ImportReport | None = None, mapping: dict | None = None) -> dict[str, Section]:
    report = report if report is not None else ImportReport()
    df = read_table(source)
    cols = _resolve(df, SECTION_ALIASES, mapping)
    missing = [c for c in ("course", "section", "days") if c not in cols]
    if "time" not in cols and not ("start" in cols and "end" in cols):
        missing.append("start/end (or time)")
    if missing:
        found = ", ".join(map(str, df.columns))
        report.errors.append(f"sections: missing column(s) {', '.join(missing)}; found {found}")
        return {}
    sections: dict[str, Section] = {}
    tba_rows: list[tuple[int, str]] = []  # (row, key) of a Day "TBA" row that opened its section
    zero_max: list[str] = []  # sections whose max is a typed 0: a max, not a blank, so the room is not used instead
    for i, row in zip(df.index + 2, df.to_dict("records")):
        try:
            course = normalize_course(_cell(row, cols, "course"))
            sec = str(_cell(row, cols, "section")).strip().upper()
            if not course or not sec:
                raise ValueError("blank course or section")
            key = f"{course} {sec}"
            # 2026-11-05: Day "TBA" (the convert writes it for an offering the sheets list as TBA) is a section with no
            # meeting time: placeable, never a time conflict, shown as TBA. A blank Day is still an error.
            tba = str(_cell(row, cols, "days")).strip().upper() == "TBA"
            if tba:
                if key in sections:  # a TBA row beside a timed row of the same section adds nothing
                    continue
                meeting = None
                tba_rows.append((i, key))
            else:
                if "time" in cols and _cell(row, cols, "time"):
                    start_raw, end_raw = re.split(r"\s*[-–]\s*", str(_cell(row, cols, "time")), maxsplit=1)
                else:
                    start_raw, end_raw = _cell(row, cols, "start"), _cell(row, cols, "end")
                meeting = Meeting(parse_days(_cell(row, cols, "days")), parse_time(start_raw), parse_time(end_raw))
                if meeting.end <= meeting.start:
                    raise ValueError("end time is not after start time")
            # 2026-11-05 (the owner's decision 3): the same mini rule as the school workbooks (timeparse.mini_of): the
            # section letter's digit first (A1 / A3 -> mini 1, A2 / A4 -> mini 2), the Session / Mini column only when
            # the letter has none, the full semester otherwise. Before this the CSV path read the column alone, so
            # a file without one made every A1 / A2 a full-semester section (and a clash the workbook path never saw).
            # The warning for a cell that was not used (timeparse.mini_note) is the workbook path's, word for word.
            session_cell = _cell(row, cols, "mini", "")
            mini = mini_of(sec, session_cell)
            session_note = mini_note(f"sections row {i}", key, sec, session_cell)
            if session_note:
                report.warnings.append(session_note)
            units = _int(_cell(row, cols, "units"), 12 if mini == "F" else 6)
            # a timed row after a TBA placeholder of the same section DEFINES the section (PR #131 review: the
            # extra-meeting branch read only the meeting, so the row's max and enrollment were lost); whatever the
            # placeholder knew that this row leaves blank is carried over below
            placeholder = sections.pop(key) if key in sections and not sections[key].meetings else None
            if key in sections:  # extra meeting row (e.g. recitation) for the same section
                # round 2 review (2026-10-31, #114): the row's own room and seats stay on its meeting when it names
                # another room than the section's first row; dropping them pooled every meeting in the first room
                room = str(_cell(row, cols, "room")).strip()[:80] if "room" in cols else ""
                # round 2 re-review (2026-10-31): a blank Room cell is no room (nothing forward-fills merged cells), so
                # the meeting is TBA, never the first row's room: it pooled there and read full / over capacity
                blank = not room and "room" in cols and bool(sections[key].room)
                room = NO_ROOM if blank else room
                if room and normalize_room(room) != normalize_room(sections[key].room):
                    same_column = cols.get("room_capacity") == cols.get("capacity")
                    row_seats = 0 if same_column or blank else seat_count(_cell(row, cols, "room_capacity")) or 0
                    meeting = replace(meeting, room=room, room_capacity=row_seats)
                if meeting not in sections[key].meetings:  # the same meeting listed twice is one meeting
                    sections[key].meetings.append(meeting)
                continue
            seats, typed = {}, {}
            treated = {"capacity": "max unknown", "enrolled": "0 taken elsewhere", "room_capacity": "room seats unknown",
                       "limit": "the smaller of the max and the room"}
            for fld in ("capacity", "enrolled", "room_capacity", "limit"):
                raw = _cell(row, cols, fld)
                n = seat_count(raw)
                same_column = fld == "room_capacity" and cols.get("room_capacity") == cols.get("capacity")
                if n is None and str(raw).strip() not in ("", "nan", "None") and not same_column:
                    report.warnings.append(f"sections row {i}: {key} {fld} {str(raw).strip()!r} is not a whole number; "
                                           f"treated as {treated[fld]}")
                seats[fld] = n or 0
                typed[fld] = n is not None
            if seats["capacity"] > MAX_ENROLLMENT_MAX:
                # a sentinel such as 999999 for "unlimited": the app stores no max above this, so it is none here too,
                # named on its row, instead of the whole upload being refused when it is saved (round 9 review)
                report.warnings.append(f"sections row {i}: {key} max {seats['capacity']} is above "
                                       f"{MAX_ENROLLMENT_MAX:,}; treated as no max")
                seats["capacity"], typed["capacity"] = 0, False
            # a typed 0 in the convert's own file (it has the limit) was reported by the convert already (round 9 review)
            if typed["capacity"] and not seats["capacity"] and not typed["limit"]:
                zero_max.append(key)
            sections[key] = Section(
                course=course,
                section=sec,
                title=str(_cell(row, cols, "title")),
                short_name=" ".join(str(_cell(row, cols, "short_name")).split())[:40],
                units=units,
                mini=mini,
                meetings=[meeting] if meeting else [],
                # the limit (round 9): the convert's own when the file has it (room edits applied), else the smaller
                # of the max and the room's seats, the one that is known when the other is not; a typed 0 max is
                # flagged below, and the room stays the limit there (the engine reads a limit of 0 as "no max")
                capacity=seats["limit"] if typed["limit"] else section_limit(seats["capacity"], seats["room_capacity"]),
                enrolled=seats["enrolled"],
                room=str(_cell(row, cols, "room")).strip()[:80] if "room" in cols else "",
                room_capacity=seats["room_capacity"],
                max_enrollment=seats["capacity"],  # the max as typed, so a room edited later can be applied
            )
            if placeholder is not None:
                # text the row leaves blank, and numbers the row did not TYPE (a typed 0 is a value, not a blank:
                # PR #131 review), come from the placeholder
                new = sections[key]
                for fld in ("title", "short_name", "room"):
                    if not getattr(new, fld) and getattr(placeholder, fld):
                        setattr(new, fld, getattr(placeholder, fld))
                blank = {"enrolled": not typed["enrolled"], "room_capacity": not typed["room_capacity"],
                         "max_enrollment": not typed["capacity"]}
                for fld, missing in blank.items():
                    if missing and getattr(placeholder, fld):
                        setattr(new, fld, getattr(placeholder, fld))
                if not typed["limit"]:  # the limit follows the max and room seats now known (PR #131 review)
                    new.capacity = section_limit(new.max_enrollment, new.room_capacity)
        except (ValueError, TypeError) as exc:
            report.errors.append(f"sections row {i}: {exc}")
    for i, key in tba_rows:  # still no meeting once every row is read (a later row may have given it a time)
        if key in sections and not sections[key].meetings:
            report.inventory_note(f"sections row {i}: {key} has no meeting time yet (TBA); kept, never a time conflict",
                                  "tba", section=key)
    if zero_max:
        report.warnings.append(f"sections: {len(zero_max)} section(s) have a max of 0 (e.g. {zero_max[0]}). A limit of 0 "
                               "would mean no max, so the room's seats are used where known. If a section is closed, "
                               "take it off the sheet.")
    return sections


def load_students(source, report: ImportReport | None = None, mapping: dict | None = None) -> dict[str, Student]:
    report = report if report is not None else ImportReport()
    df = read_table(source)
    cols = _resolve(df, STUDENT_ALIASES, mapping)
    missing = [c for c in ("andrew_id", "program") if c not in cols]
    if missing:
        found = ", ".join(map(str, df.columns))
        if "andrew_id" in missing:
            report.errors.append(
                "Students file needs an Andrew ID column (Andrew ID, Student ID, or User ID). "
                f"Found headers: {found or '(none)'}."
            )
        else:
            report.errors.append(f"students: missing column(s) {', '.join(missing)}; found {found}")
        return {}
    students: dict[str, Student] = {}
    email_ids = 0
    for i, row in zip(df.index + 2, df.to_dict("records")):
        raw_id = str(_cell(row, cols, "andrew_id"))
        aid = normalize_andrew_id(raw_id)
        if "@" in raw_id:
            email_ids += 1
        if not ANDREW_ID_RE.match(aid):
            report.errors.append(f"students row {i}: invalid Andrew ID {aid!r}")
            continue
        if aid in students:
            report.warnings.append(f"students row {i}: duplicate Andrew ID {aid!r} (kept first)")
            continue
        program = str(_cell(row, cols, "program")).strip().upper()
        if not program:
            report.errors.append(f"students row {i}: {aid} has no program")
            continue
        name = swap_last_first(_cell(row, cols, "name"))
        if not name:
            first = str(_cell(row, cols, "first")).strip()
            last = str(_cell(row, cols, "last")).strip()
            name = " ".join(p for p in (first, last) if p)
        track = str(_cell(row, cols, "track")).strip()
        if track.upper() == program:  # the code as uploaded only when the mapping changed it
            track = ""
        students[aid] = Student(aid, program, name, track)
    if email_ids:
        report.warnings.append(f"students: {email_ids} Andrew ID(s) were email addresses; the part before @ was kept")
    return students


def load_exemptions(source, report: ImportReport | None = None, mapping: dict | None = None) -> dict[str, set[str]]:
    report = report if report is not None else ImportReport()
    df = read_table(source)
    cols = _resolve(df, EXEMPTION_ALIASES, mapping)
    missing = [c for c in ("andrew_id", "course") if c not in cols]
    if missing:
        report.errors.append(f"exemptions: missing column(s) {', '.join(missing)}")
        return {}
    out: dict[str, set[str]] = {}
    for row in df.to_dict("records"):
        aid = normalize_andrew_id(_cell(row, cols, "andrew_id"))
        course = normalize_course(_cell(row, cols, "course"))
        if aid and course:
            out.setdefault(aid, set()).add(course)
    return out


def load_programs(requirements_source, settings_source=None, report: ImportReport | None = None,
                  mapping: dict | None = None, settings_mapping: dict | None = None) -> dict[str, Program]:
    report = report if report is not None else ImportReport()
    df = read_table(requirements_source)
    cols = _resolve(df, PROGRAM_ALIASES, mapping)
    if "program" not in cols or "course" not in cols:
        report.errors.append("programs: need columns program, course")
        return {}
    programs: dict[str, Program] = {}
    for row in df.to_dict("records"):
        name = str(_cell(row, cols, "program")).strip().upper()
        course = normalize_course(_cell(row, cols, "course"))
        if not name or not course:
            continue
        prog = programs.setdefault(name, Program(name))
        if course not in prog.core_courses:
            prog.core_courses.append(course)
        if not prog.sheet:  # first row wins: one office tab per program (#111)
            prog.sheet = str(_cell(row, cols, "sheet")).strip()[:40]
    if settings_source is not None:
        load_program_settings(settings_source, programs, report, settings_mapping)
    return programs


def load_program_settings(source, programs: dict[str, Program], report: ImportReport | None = None,
                          mapping: dict | None = None) -> dict[str, Program]:
    """Fill unit targets and contacts into `programs` (in place) from a program-settings table."""
    report = report if report is not None else ImportReport()
    sdf = read_table(source)
    scols = _resolve(sdf, SETTINGS_ALIASES, mapping)
    if "program" not in scols:
        report.errors.append("program settings: need column program")
        return programs
    for i, row in zip(sdf.index + 2, sdf.to_dict("records")):
        name = str(_cell(row, scols, "program")).strip().upper()
        if not name:
            continue
        if name not in programs:
            report.warnings.append(f"program settings: {name!r} has no required courses listed")
            programs[name] = Program(name)
        prog = programs[name]
        try:
            prog.core_unit_target = _int(_cell(row, scols, "core_unit_target"))
            prog.elective_units = _int(_cell(row, scols, "elective_units"))
        except (ValueError, TypeError) as exc:
            report.errors.append(f"program settings row {i}: {exc}")
        prog.advisor_emails = str(_cell(row, scols, "advisor_emails"))
        prog.director_emails = str(_cell(row, scols, "director_emails"))
    return programs


def placement_impact(ds: Dataset) -> list[dict]:
    """#119: every placement (the Master's cell) into a choice group the student's program lists fewer than two
    members of, with what each candidate policy would require of that student from the group. Read-only: never
    changes ds.placements. The office has not chosen; the engine today does "curriculum_wins" (Dataset.groups_for).

    Row: andrew_id, program, group, options (the group's courses), placed (the cell as written), listed (the group's
    courses the program's curriculum lists), curriculum_wins / master_wins (courses required from the group under
    each policy, after exemptions), differs (the two policies require different courses). 2026-11-20: an EXEMPT mark
    under a member the program does not list, where it lists exactly one other member, is a row too (placed "EXEMPT",
    with the mark's ``column``). A row that differs with one listed course is a question on Upload (sheet-questions.ts
    mapQuestions); a row whose program lists none of the group stays a note."""
    groups = {g.id: g for g in ds.placement_groups}
    out: list[dict] = []
    for aid in sorted(ds.placements):
        st = ds.students.get(aid)
        if st is None or st.program not in ds.programs:
            continue
        applies = {g.id for g in ds.groups_for(st.program)}
        cores = ds.programs[st.program].core_courses
        exempt = ds.exemptions.get(aid, set())
        for gid, raw in sorted(ds.placements[aid].items()):
            choice = str(raw or "").strip()
            if gid.startswith(COURSE_MARK):
                # a Master cell kept against its column's course (2026-11-05): the groups it speaks to are this
                # term's explicit groups holding the cell's course (PR #131 review: these were skipped, so the
                # "Master sheet vs Curriculum map" table went quiet)
                column = gid[len(COURSE_MARK):]
                # a mark Build honours is no "ignored placement" (PR #131 review): under a member of one of the
                # student's own groups it is the pick; under a definite core it is a replacement (Dataset.replacements)
                if column in ds.replacements(aid) or any(column in x.courses for x in ds.groups_for(st.program)):
                    continue
                if choice.upper() == "EXEMPT":
                    # 2026-11-20 (the build plan, 3.5): EXEMPT under a member of a group the program does not apply,
                    # when the program lists exactly one other member (MS-DA EXEMPT under 90-711, its map lists 90-777):
                    # Upload asks whether the student is exempt from the listed course too. EXEMPT on the program's own
                    # listed course (AIM 95-888, HCA 90-777) is plain and gives no row.
                    for g in ds.placement_groups:
                        listed = [c for c in g.courses if c in cores]
                        if g.id in applies or column not in g.courses or len(listed) != 1 or listed[0] == column:
                            continue
                        curriculum = [] if listed[0] in exempt else listed
                        out.append({"andrew_id": aid, "program": st.program, "group": g.id, "options": list(g.courses),
                                    "placed": "EXEMPT", "listed": listed, "curriculum_wins": curriculum,
                                    "master_wins": [], "differs": bool(curriculum), "column": column})
                    continue
                hits = [x for x in ds.placement_groups if choice in x.courses and (column in x.courses or column == choice)]
            else:
                hits = [groups[gid]] if gid in groups else []
            for g in hits:
                if g.id in applies or choice not in g.courses:
                    continue
                out.append(_impact_row(aid, st.program, g, choice, cores, exempt))
    return out


def _impact_row(aid: str, program: str, g, choice: str, cores: list[str], exempt: set[str]) -> dict:
    """One row of placement_impact: the group's courses the curriculum lists, and what each policy would require."""
    listed = [c for c in g.courses if c in cores]
    curriculum = [c for c in listed if c not in exempt]
    master = [] if any(c in exempt for c in g.courses) else [choice]  # as required_courses treats a group
    return {"andrew_id": aid, "program": program, "group": g.id, "options": list(g.courses),
            "placed": choice, "listed": listed, "curriculum_wins": curriculum, "master_wins": master,
            "differs": set(curriculum) != set(master)}


def validate_dataset(ds: Dataset, report: ImportReport | None = None) -> ImportReport:
    """Cross-file checks: unknown programs, courses, students."""
    report = report if report is not None else ImportReport()
    from .limits import check_workload
    try:
        check_workload(ds)
    except ValueError as exc:
        report.errors.append(str(exc))
        return report
    offered = {s.course for s in ds.sections.values()}
    for prog in ds.programs.values():
        for c in prog.core_courses:
            if c not in offered:
                report.warnings.append(f"program {prog.name}: required course {c} has no sections this term")
    per_program = Counter(s.program for s in ds.students.values())
    for p in sorted(set(per_program) - set(ds.programs)):
        report.warnings.append(f"{per_program[p]} student(s) in program {p!r}, which has no requirements defined")
    # A placement into a group the student's program lists fewer than two members of: Dataset.groups_for never
    # applies that group, so required_courses ignores the placement. Say so once per program and course; the
    # per-student rows (placement_impact) go back to Upload for the office's decision (#119).
    # 2026-11-20: the rows that differ with one listed course are questions on Upload (sheet-questions.ts mapQuestions)
    ignored: Counter[tuple[str, str, str, bool]] = Counter()
    first: dict[tuple[str, str, str, bool], dict] = {}
    for r in placement_impact(ds):
        key = (r["program"], r["placed"], r["group"], bool(r["differs"] and len(r["listed"]) == 1))
        ignored[key] += 1
        first.setdefault(key, r)
    for (program, course, gid, asked), n in sorted(ignored.items()):
        r = first[(program, course, gid, asked)]
        if asked and course == "EXEMPT":
            report.warnings.append(
                f"{n} {program} exemption(s) under {r.get('column', '')}: the curriculum map lists only "
                f"{r['listed'][0]} of {', '.join(r['options'])} for {program}. Upload asks whether they are exempt "
                f"from {r['listed'][0]} too."
            )
        elif asked:
            # 2026-11-20 (the build plan, 3.5 and 13.7): a question on Upload, no longer a note
            report.warnings.append(
                f"{n} {program} placement(s) into {course}: the curriculum map lists only {r['listed'][0]} of "
                f"{', '.join(r['options'])} for {program}. Upload asks which course they take."
            )
        else:
            report.warnings.append(
                f"{n} {program} placement(s) into {course} ignored: the curriculum map lists only "
                f"{', '.join(r['listed']) if r['listed'] else 'none'} of {', '.join(r['options'])} for {program}, "
                "so the group does not apply."
            )
    for aid, courses in ds.exemptions.items():
        if aid not in ds.students:
            report.warnings.append(f"exemption for unknown student {aid!r}")
            continue
        req = set(ds.programs.get(ds.students[aid].program, Program("")).core_courses)
        for c in sorted(courses - req):
            report.warnings.append(f"exemption {aid}/{c}: course is not a core requirement of {ds.students[aid].program}")
    return report


def load_dataset(
    sections, students, programs, program_settings=None, exemptions=None, mapping: dict | None = None
) -> tuple[Dataset, ImportReport]:
    """`mapping`: optional {file kind: {field: column}} (see suggest_mapping) replacing auto-detection per file."""
    m = mapping or {}
    report = ImportReport()
    ds = Dataset(
        sections=load_sections(sections, report, m.get("sections")),
        students=load_students(students, report, m.get("students")),
        programs=load_programs(programs, program_settings, report, m.get("programs"), m.get("program_settings")),
        exemptions=load_exemptions(exemptions, report, m.get("exemptions")) if exemptions is not None else {},
    )
    validate_dataset(ds, report)
    return ds, report


def load_folder(folder: str | Path) -> tuple[Dataset, ImportReport]:
    """Load the standard file set (see templates/) from a folder."""
    folder = Path(folder)

    def pick(stem: str, required=True):
        for ext in (".csv", ".xlsx"):
            p = folder / f"{stem}{ext}"
            if p.exists():
                return p
        if required:
            raise FileNotFoundError(f"{stem}.csv/.xlsx not found in {folder}")
        return None

    return load_dataset(
        pick("sections"),
        pick("students"),
        pick("programs"),
        pick("program_settings", required=False),
        pick("exemptions", required=False),
    )
