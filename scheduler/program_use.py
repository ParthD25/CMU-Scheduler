"""Which classes the programs use (the owner, 2026-11-20: Erin does not need notes about classes no program uses).

TS twin: src/lib/program-use.ts. tests/fixtures/program_use_vectors.json holds the cases both must agree on.

A course is a class the programs use when any of these holds:
  * it is on any program's curriculum (``coreCourses``);
  * it is a member of any either-or set (``placementGroups``);
  * a placement or exemption cell places a student into it (a ``placements`` value that is not EXEMPT);
  * a row of the term holds it: a student placed in it or left out of it, or a Master sheet placement.

A course only marked EXEMPT does not count. With no programs at all the answer is None: every class counts and
nothing is folded or hidden. The rule only decides what the browser folds or hides by default. It never changes a
stored count, a download, a build or a check.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

EXEMPT = "EXEMPT"


def _get(obj: Any, *names: str, default=None):
    """The first of ``names`` on a dict (dataset JSON) or an object (models.Dataset), else ``default``."""
    for name in names:
        if isinstance(obj, Mapping):
            if name in obj:
                return obj[name]
        elif hasattr(obj, name):
            return getattr(obj, name)
    return default


def program_courses(ds: Any, rows: Iterable[Any] = ()) -> set[str] | None:
    """The courses the programs use, or None (no programs: every class counts).

    ``ds`` is a dataset as JSON (``programs[].coreCourses``, ``placementGroups[].courses``, ``placements``) or a
    models.Dataset. ``rows`` are any rows whose second item is a course: assignments, unplaced rows or Master seed rows.
    """
    programs = _get(ds, "programs", default=None) or {}
    progs = list(programs.values()) if isinstance(programs, Mapping) else list(programs)
    if not progs:
        return None
    out: set[str] = set()
    for p in progs:
        for c in _get(p, "coreCourses", "core_courses", default=()) or ():
            if c:
                out.add(str(c))
    for g in _get(ds, "placementGroups", "placement_groups", default=()) or ():
        for c in _get(g, "courses", default=()) or ():
            if c:
                out.add(str(c))
    for cells in (_get(ds, "placements", default=None) or {}).values():
        for value in (cells or {}).values():
            v = str(value or "").strip()
            if v and v.upper() != EXEMPT:
                out.add(v)
    for row in rows:
        if len(row) > 1 and row[1]:
            out.add(str(row[1]))
    return out


def course_of(key: str) -> str:
    """The course of a section key ("95-703 A" -> "95-703")."""
    return key.strip().split(" ", 1)[0] if key else ""


def is_program_section(use: set[str] | None, key: str) -> bool:
    """True when the section's course is a class the programs use, and always when ``use`` is None."""
    return use is None or course_of(key) in use
