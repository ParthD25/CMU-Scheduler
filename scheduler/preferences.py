"""Students' preferred courses (2026-11-20; the build plan, section 4, and its order in 3.1).

A Master sheet tab whose name contains "preference" (any case) lists one row per student per requirement: the Andrew ID
and a course number or a section of a course. Each value is read with the SAME cell reader as the exemptions tabs
(school_bundle.read_exemption_cell). Such a tab is never read as an exemptions or placement tab.

The order is: an exemption, then a placement, then Erin's answer on Upload, then a preference, then the program's pick
or a confirmed default. A preference never overrides an exemption, a placement, an answer, a lock, a room, TBA or Z.

* ``parse_preference_tabs`` reads the tabs; ``check_preferences`` decides which rows can be used (the rest are notes
  Upload shows, with the reason).
* ``apply_preferences`` writes a used course preference as an ordinary ``course_<C> = C`` mark, only for a student with
  nothing else deciding that requirement. The app does this before the engine (src/lib/preferences.ts
  applyPreferences, only with the term's setting on); this is its twin, pinned by tests/fixtures/preference_vectors.json.
* ``wished_sections``: a preferred section is a soft wish the engine honours only when the section has a seat, fits the
  student's week and evenness stays within the band (engine._State.cost, Settings.use_preferences).
"""
from __future__ import annotations

import re
from dataclasses import dataclass, replace

from .models import COURSE_MARK, Dataset

PREF_WORD = "preference"
# a stored value: a course number, or a course number and a section letter ("90-711", "90-711 B")
PREF_VALUE = re.compile(r"^\d{2}-\d{3}( [A-Z][A-Z0-9]{0,3})?$")
PREF_VALUE_MAX = 40
PREFS_PER_STUDENT_MAX = 12
# the soft cost of every other section of a course whose section the student prefers (engine._State.cost)
WISH_COST = 25.0

_VALUE_WORDS = ("prefer", "course", "section", "choice")
_NOT_VALUE = ("andrew id", "andrewid", "andrew", "student id", "last", "first", "name", "degree program track code",
              "program", "track", "degree")


def is_preference_tab(name) -> bool:
    """A tab whose name contains "preference", in any case."""
    return PREF_WORD in str(name or "").strip().lower()


@dataclass(frozen=True)
class PrefRow:
    """One filled row of a preferences tab, as read."""

    andrew_id: str
    sheet: str
    row: int
    tab_course: str
    read: object  # school_bundle.CellRead


def _value_col(header: list, c_id: int, body: list, read) -> int | None:
    """The column whose header names a preference, a course, a section or a choice. Failing that, the one column left
    that is not an id or a name column, but only when at least one of its filled cells reads as a course, a section or
    an exemption word (``read``: the exemptions cell reader). An Email or Notes column is never read as preferences: the
    tab is then named on Upload as not read."""
    from .school_bundle import _blank, _norm_header

    norms = [_norm_header(h) for h in header]
    for i, n in enumerate(norms):
        if i != c_id and any(w in n for w in _VALUE_WORDS):
            return i
    left = [i for i, n in enumerate(norms)
            if i != c_id and n and not any(n == w or n.startswith(w) or w in n.split() for w in _NOT_VALUE)]
    if len(left) != 1:
        return None
    i = left[0]
    cells = [row[i] for row in body if row is not None and len(row) > i and not _blank(row[i])]
    return i if any(read(v).kind != "unreadable" for v in cells) else None


def parse_preference_tabs(book, sets=()) -> tuple[list[PrefRow], list[dict], list[str]]:
    """Every visible tab whose name contains "preference" (hidden tabs are never in ``book``). Returns (the rows read,
    the tabs not read as {sheet, why: "no_id" | "no_value"}, the names of the tabs read that have rows). A row with a
    blank Andrew ID or a blank value gives nothing; an address keeps the part before @."""
    from .ingest import normalize_andrew_id
    from .school_bundle import TAB_COURSE, _blank, _book, _header_idx, read_exemption_cell

    rows_out: list[PrefRow] = []
    not_read: list[dict] = []
    read_tabs: list[str] = []
    for sheet, rows in _book(book).items():
        if not is_preference_tab(sheet) or not rows:
            continue
        header = list(rows[0] or [])
        if not any(not _blank(h) for h in header):
            # no header on row 1 (a blank row above it): named on Upload as not read, never dropped in silence. A tab
            # with no filled cell at all has nothing to read and is skipped
            if any(not _blank(v) for row in rows if row for v in row):
                not_read.append({"sheet": sheet, "why": "no_id"})
            continue
        c_id = _header_idx(header, "andrew id", "andrewid", "andrew", "student id")
        if c_id is None:
            not_read.append({"sheet": sheet, "why": "no_id"})
            continue
        named = TAB_COURSE.search(sheet)
        tab_course = f"{named.group(1)}-{named.group(2)}" if named else ""
        c_val = _value_col(header, c_id, rows[1:], lambda v: read_exemption_cell(v, tab_course or None, sets))
        if c_val is None:
            not_read.append({"sheet": sheet, "why": "no_value"})
            continue
        found = 0
        for rnum, row in enumerate(rows[1:], 2):
            if row is None or _blank(row[c_id] if len(row) > c_id else None):
                continue
            value = row[c_val] if len(row) > c_val else None
            if _blank(value):
                continue
            aid = normalize_andrew_id(str(row[c_id]).strip().lower().split("@", 1)[0])
            if not aid:
                continue
            rows_out.append(PrefRow(aid, sheet, rnum, tab_course, read_exemption_cell(value, tab_course or None, sets)))
            found += 1
        if found:
            read_tabs.append(sheet)
    return rows_out, not_read, read_tabs


def _value_of(read) -> str:
    if read.kind != "placement":
        return ""
    return f"{read.course} {read.section}" if read.section else read.course


def _moved_by_answer(course: str, exempt_from: set[str], program: str, groups) -> bool:
    """Review (2026-11-21): whether a student marked exempt from `exempt_from` could still take `course` for that
    requirement: a multi-course cell of their own program lists both, and they are not exempt from `course` itself.
    Then the Build page's answer for the cell decides: "Just the named course" moves them to another of its courses,
    and the engine tries the preferred one first (engine._preferred); "All of them" waives the cell and the preference
    is not used."""
    if not program or course in exempt_from:
        return False
    return any(len(g.courses) >= 2 and course in g.courses and exempt_from & set(g.courses) and program in g.programs
               for g in groups)


def check_preferences(rows: list[PrefRow], kept, held: set[tuple[str, str]], components: dict,
                      labels: dict[str, str], students: set[str], section_keys: set[str],
                      program_of: dict[str, str] | None = None, groups=()
                      ) -> tuple[dict[str, list[str]], list[dict]]:
    """Which rows can be used. ``kept``: the exemptions cells the merge kept (school_bundle.merge_sheet_cells); ``held``:
    the (andrew_id, requirement key) pairs Upload asks about. Returns (stored {andrew_id: [value, ...]}, notes). Each
    note is {andrew_id, sheet, row, value, label, why, where?, placed?, other_sheet?, other_row?, cell_why?}; the cell's text is
    never in it. ``why``, the first that holds: unknown_student, unreadable, is_exempt_word, other_course, exempt,
    placed, asked, no_choice, no_section, two_values, too_many, else used, or if_moved: stored, but used only when the
    student is moved off a course they are exempt from (their own program's cell lists both, ``program_of`` and
    ``groups``; the Build page's answer "Just the named course", _moved_by_answer)."""
    from .school_bundle import SheetCell, _cell_requirement, _sheet_label, mark_course

    by_key: dict[tuple[str, str], list] = {}
    for c in kept:
        key, _courses = _cell_requirement(c, components)
        by_key.setdefault((c.andrew_id, key), []).append(c)
    notes: list[dict] = []
    candidates: list[tuple[dict, str, str]] = []  # (note, key, value)
    moved: set[tuple[str, int]] = set()  # (sheet, row) of rows stored for a student moved off an exempt course
    for r in rows:
        value = _value_of(r.read)
        key, courses = _cell_requirement(SheetCell(r.andrew_id, r.sheet, r.row, r.tab_course, r.read), components)
        label = labels.get(key) or (", ".join(courses) if courses else "a course this tab does not name")
        note: dict = {"andrew_id": r.andrew_id, "sheet": r.sheet, "row": r.row, "value": value or r.read.named,
                      "label": label}
        mine = by_key.get((r.andrew_id, key), [])
        course = r.read.course
        exempt_from = {mark_course(c) for c in mine if c.read.kind == "exempt"}
        if_moved = bool(exempt_from) and _moved_by_answer(course, exempt_from, (program_of or {}).get(r.andrew_id, ""),
                                                          groups)
        if r.andrew_id not in students:
            note["why"] = "unknown_student"
        elif r.read.kind == "unreadable":
            note.update(why="unreadable", cell_why=r.read.why)
        elif r.read.kind == "exempt":
            note["why"] = "is_exempt_word"
        elif r.tab_course and course != r.tab_course and course not in components.get(r.tab_course, frozenset()):
            note["why"] = "other_course"
        elif exempt_from and not if_moved:
            note["why"] = "exempt"
        elif any(c.read.kind == "placement" for c in mine):
            c = next(c for c in mine if c.read.kind == "placement")
            note.update(why="placed", where=f"{_sheet_label(c.sheet)} row {c.row}", placed=c.read.course)
        elif (r.andrew_id, key) in held:
            note["why"] = "asked"
        elif course not in components and not r.read.section:
            note["why"] = "no_choice"
        elif (r.read.section and value not in section_keys) or not PREF_VALUE.match(value) \
                or len(value) > PREF_VALUE_MAX:
            note["why"] = "no_section"
        else:
            candidates.append((note, key, value))
            if if_moved:
                moved.add((r.sheet, r.row))
            continue
        notes.append(note)
    values: dict[tuple[str, str], list[tuple[str, str, int]]] = {}
    for note, key, value in candidates:
        values.setdefault((note["andrew_id"], key), []).append((value, note["sheet"], note["row"]))
    stored: dict[str, list[str]] = {}
    seen: set[tuple[str, str]] = set()
    for note, key, value in candidates:
        pair = (note["andrew_id"], key)
        others = [(sheet, row) for v, sheet, row in values[pair] if v != value]
        if others:
            # the other row may be on another preferences tab: its tab goes with its row
            notes.append({**note, "why": "two_values", "other_sheet": others[0][0], "other_row": others[0][1]})
            continue
        if pair in seen:
            continue  # the same value again: stored once, and not a note
        seen.add(pair)
        mine = stored.setdefault(note["andrew_id"], [])
        if len(mine) >= PREFS_PER_STUDENT_MAX:
            notes.append({**note, "why": "too_many"})
            continue
        mine.append(value)
        notes.append({**note, "why": "if_moved" if (note["sheet"], note["row"]) in moved else "used"})
    notes.sort(key=lambda n: (n["sheet"], n["row"]))
    return {a: v for a, v in stored.items() if v}, notes


def _course_of(value: str) -> str:
    return value.split(" ", 1)[0]


def apply_preferences(ds: Dataset, locked=frozenset()) -> Dataset:
    """The dataset with each used course preference written as a ``course_<C> = C`` mark: only for a student whose
    either-or requirement holding C has nothing deciding it (no exemption, no mark, no pick, no answer written as a
    mark), who holds no locked row of that requirement, and only when C has a section that is not Z and has a meeting
    time (what Erin's pick buttons offer). One course per requirement still
    holds (the first value wins; the requirement is then decided). ``locked``: (andrew_id, course) pairs the build
    keeps. ``ds`` itself when nothing changes; it is never changed. TS twin: src/lib/preferences.ts applyPreferences."""
    if not ds.preferences:
        return ds
    out: dict[str, dict[str, str]] | None = None
    view = ds
    for aid in sorted(ds.preferences):
        st = ds.students.get(aid)
        if st is None:
            continue
        for value in ds.preferences[aid]:
            course = _course_of(value)
            for g in ds.groups_for(st.program):
                if course not in g.courses:
                    continue
                # nothing deciding the requirement yet ("") -> the preference becomes the pick. A student exempt from
                # the named course under EXEMPT_FIRST_ONLY ("remaining") gets no mark here (review, 2026-11-21): the
                # engine tries their preferred course first while it has a seat and keeps the others as alternatives
                # (engine._preferred), so a full preferred course never leaves them with none.
                if view.group_state(aid, g)[0] != "":
                    continue
                if any((aid, c) in locked for c in g.courses):
                    continue
                # only a course Erin could pick on Upload: a section that is not Z and has a meeting time (choices.ts
                # notOfferedTitle). A Z-only or TBA-only course would tie the student to a course the build may not fill
                if not any(not x.z_section and not x.time_tba for x in ds.sections_for(course)):
                    continue
                if out is None:
                    out = {a: dict(v) for a, v in ds.placements.items()}
                    view = replace(ds, placements=out)
                out.setdefault(aid, {})[f"{COURSE_MARK}{course}"] = course
    return ds if out is None else view


def wished_sections(ds: Dataset) -> dict[tuple[str, str], str]:
    """(andrew_id, course) -> the preferred section key, for every stored value with a section on the courses tab."""
    out: dict[tuple[str, str], str] = {}
    for aid, values in ds.preferences.items():
        if aid not in ds.students:
            continue
        for value in values:
            if " " in value and value in ds.sections:
                out.setdefault((aid, _course_of(value)), value)
    return out
