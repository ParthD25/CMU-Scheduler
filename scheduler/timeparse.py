"""Lenient parsing of the day / time / mini formats found in S3 and Tableau exports."""
from __future__ import annotations

import re

from .models import DAYS

_DAY_WORDS = {
    "MON": "M", "MONDAY": "M",
    "TUE": "T", "TUES": "T", "TUESDAY": "T",
    "WED": "W", "WEDNESDAY": "W",
    "THU": "R", "THUR": "R", "THURS": "R", "THURSDAY": "R", "TH": "R",
    "FRI": "F", "FRIDAY": "F",
    "SAT": "S", "SATURDAY": "S", "SUN": "U", "SUNDAY": "U",
}


def parse_days(raw: str) -> str:
    """'MW', 'M W', 'TR', 'TuTh', 'Mon/Wed', 'T,Th' -> canonical 'MW' / 'TR'."""
    text = str(raw or "").strip().upper()
    if not text:
        raise ValueError("empty days")
    found: set[str] = set()
    tokens = [t for t in re.split(r"[\s,/;&+-]+", text) if t]
    for tok in tokens:
        if tok in _DAY_WORDS:
            found.add(_DAY_WORDS[tok])
            continue
        i = 0
        while i < len(tok):
            two = tok[i : i + 2]
            if two in ("TH", "TU"):
                found.add("R" if two == "TH" else "T")
                i += 2
                continue
            ch = tok[i]
            if ch in DAYS:
                found.add(ch)
            else:
                raise ValueError(f"unrecognised day code {raw!r}")
            i += 1
    if not found:
        raise ValueError(f"no meeting days in {raw!r}")
    return "".join(d for d in DAYS if d in found)


def parse_time(raw) -> int:
    """'8:00AM', '08:00', '1:30 PM', '1330', 13.5, datetime.time -> minutes after midnight."""
    if hasattr(raw, "hour") and hasattr(raw, "minute"):
        return raw.hour * 60 + raw.minute
    if isinstance(raw, (int, float)) and not isinstance(raw, bool):
        if 0 <= raw < 1:  # Excel fraction of a day
            return int(round(raw * 24 * 60))
        if raw < 24:
            return int(round(raw * 60))
        raw = f"{int(raw):04d}"
    text = str(raw or "").strip().upper().replace(".", "")
    m = re.fullmatch(r"(\d{1,2})(?::?(\d{2}))?(?::\d{2})?\s*(AM|PM|A|P)?", text)
    if not m:
        raise ValueError(f"unrecognised time {raw!r}")
    hour, minute, ampm = int(m.group(1)), int(m.group(2) or 0), m.group(3)
    if ampm:
        if not 1 <= hour <= 12:
            raise ValueError(f"bad 12h time {raw!r}")
        hour = hour % 12 + (12 if ampm.startswith("P") else 0)
    if hour > 23 or minute > 59:
        raise ValueError(f"time out of range {raw!r}")
    return hour * 60 + minute


# ONE mini rule for every path (2026-11-05, the owner's decision; nothing in the browser infers a mini, so there is no
# TypeScript twin: the engine's convert and validate do it). The half of the semester is read from the SECTION LETTER:
# a section whose code ends in
# a digit right after a letter is a mini, an odd digit the first half (A1, A3, B3 -> "1"), an even one the second
# (A2, A4, H2, AA2 -> "2"); 1-4 are the office's letters, 5-9 follow the same parity. A code with no trailing digit
# (A, B, Z) is the full semester ("F", never Friday). A Session / Mini column (the CSV `mini` alias, a Master variant's
# Session column, a Tableau export's Session) is read ONLY when the letter has no mini digit, never over it: its
# values are mapped when they are unambiguous (see MINI_SESSION_WORDS and session_mini), anything else is None so the
# caller keeps the full semester and warns, naming the row.
MINI_FIRST_HALF_DIGITS = "13579"
MINI_SECOND_HALF_DIGITS = "2468"
# a section code's trailing mini digit: one digit, right after a letter ("A3", "AA2"; not "A12", not "3", not "A3b")
_SECTION_MINI_DIGIT = re.compile(r"[A-Z]([1-9])$")
# the words a Session / Mini column may hold for the full semester (spaces removed, upper case)
MINI_SESSION_WORDS: dict[str, str] = {
    "F": "F", "FULL": "F", "FULLSEMESTER": "F", "FULLTERM": "F", "SEMESTER": "F", "REGULAR": "F", "A": "F", "AA": "F",
    "NAN": "F", "NONE": "F",
    "FIRSTHALF": "1", "1STHALF": "1", "FIRSTMINI": "1", "1STMINI": "1",
    "SECONDHALF": "2", "2NDHALF": "2", "SECONDMINI": "2", "2NDMINI": "2",
}
# "1", "1.0", "M1", "MINI1", "MINI-1", "HALF1", "FALL MINI 1" (spaces removed): the half after an optional word; only
# 1 and 2 here (a bare "3" or "Session 3" is an S3 session, not a half); a letter code (A3, B4) takes the parity rule.
# The word is MINI or HALF (with anything before it) or a bare M: "TERM 1", "ROOM 1" and "SM1" are not halves
# (PR #131 review: the old `[A-Z]*?M` read any word ending in M as the mini word).
_SESSION_MINI_NUMBER = re.compile(r"^(?:[A-Z]*?(?:MINI|HALF)|M)?-?([12])(?:\.0)?$")
# a letter code in a Session cell is one of the office's section letters with a mini digit (A3, B4, AB1): A-H and 1-4
# only, so an S3 session code ("S1", "S3") is not read as a half (PR #131 review)
_SESSION_LETTER_CODE = re.compile(r"^[A-H]{1,3}[1-4]$")


def _half(digit: str) -> str:
    return "1" if digit in MINI_FIRST_HALF_DIGITS else "2"


def section_mini(section) -> str | None:
    """The half a section code names by its trailing digit ("A3" -> "1", "H2" -> "2"), None when it has none."""
    text = str(section if section is not None else "").replace("\xa0", " ").strip().upper()
    m = _SECTION_MINI_DIGIT.search(text)
    return _half(m.group(1)) if m else None


def session_mini(raw) -> str | None:
    """A Session / Mini cell: "1" / "2" / "F" when its value is unambiguous, None when it is not (blank included).
    Known: 1, 1.0, 2, M1, Mini 1, Mini-2, Half 1, first half, second mini, an office section letter with a mini digit
    (A3, A4, B1: A-H and 1-4, the same parity rule as a section letter), full, full semester, semester, F, A, AA
    (Tableau's full-semester sessions). Not known: a date, an S3 session code (S1, S3), a word that is not MINI or
    HALF before the number (Term 1), any other text."""
    text = str(raw if raw is not None else "").replace("\xa0", " ").strip().upper()
    squeezed = re.sub(r"\s+", "", text)
    if not squeezed:
        return None
    if squeezed in MINI_SESSION_WORDS:
        return MINI_SESSION_WORDS[squeezed]
    m = _SESSION_MINI_NUMBER.match(squeezed)
    if m:
        return _half(m.group(1))
    letter = section_mini(squeezed) if _SESSION_LETTER_CODE.match(squeezed) else None
    if letter:
        return letter
    if re.search(r"\bFULL\b", text):
        return "F"
    return None


def mini_of(section, session=None) -> str:
    """The mini of an offering: the section letter's digit first (A1 / A3 -> "1", A2 / A4 -> "2"), else the Session /
    Mini column when it is unambiguous, else the full semester "F". A Session value never overrides a letter digit."""
    return section_mini(section) or session_mini(session) or "F"


def cell_text(raw) -> str:
    """A Session / Mini cell as text: "" for a blank (None, NaN, an empty or whitespace-only string, or the text a
    blank becomes when a frame is stringified: "nan" / "None"), else the cell with its whitespace collapsed. The one
    blank test mini_note reads."""
    if raw is None or (isinstance(raw, float) and raw != raw):
        return ""
    text = " ".join(str(raw).replace("\xa0", " ").split())
    return "" if text in ("nan", "None") else text


def mini_note(where: str, key: str, section, session) -> str | None:
    """The import report's line for a Session / Mini cell that mini_of did not use, in one wording for the workbook
    path (school_bundle) and the CSV path (ingest.load_sections): when the section letter has a digit the cell is
    never read, and the row says so only when the cell names another half ("the letter wins"); when the letter has
    none and the cell is not understood, the offering is the full semester and the row says so. None when nothing
    needs saying (a blank cell, a cell that agrees with the letter, a cell that was read)."""
    cell = cell_text(session)
    if not cell:
        return None
    by_letter, by_cell = section_mini(section), session_mini(cell)
    if by_letter is not None:
        if by_cell is not None and by_cell != by_letter:
            return (f"{where}: {key}: the section letter says mini {by_letter}; its Session / Mini cell {cell!r} says "
                    f"{'the full semester' if by_cell == 'F' else 'mini ' + by_cell}; the letter wins")
        return None
    if by_cell is None:
        return f"{where}: {key}: Session / Mini {cell!r} not recognised; read as the full semester"
    return None


def parse_mini(raw) -> str:
    """One Session / Mini cell on its own (the Upload page's column preview): blank -> "F"; a known value by
    session_mini; anything else raises, so the preview shows "?" for it."""
    text = str(raw if raw is not None else "").strip()
    if not text:
        return "F"
    mini = session_mini(text)
    if mini is None:
        raise ValueError(f"unrecognised mini {raw!r}")
    return mini


def fmt_time(minutes: int) -> str:
    h, m = divmod(minutes, 60)
    suffix = "AM" if h < 12 else "PM"
    return f"{(h % 12) or 12}:{m:02d}{suffix}"
