"""Core data model for the scheduler.

Everything the engine touches is a plain dataclass so it is easy to inspect,
test and serialise. Times are minutes after midnight; days are single letters
M T W R F S U (R = Thursday; S = Saturday; U = Sunday, matching CMU/S3 conventions).
"""
from __future__ import annotations

from dataclasses import dataclass, field

DAYS = "MTWRFSU"
DAY_NAMES = {"M": "Mon", "T": "Tue", "W": "Wed", "R": "Thu", "F": "Fri", "S": "Sat", "U": "Sun"}

# Mini codes: "1" = first half of the semester, "2" = second half, "F" = full.
MINIS = ("1", "2", "F")

# The owner's rule (2026-11-05): two courses may overlap on a Friday (Friday sessions are occasional: recitations,
# make-ups); Monday to Thursday, and a weekend day, an overlap is a time conflict. Day letters, not the mini code "F".
# TS twins: results/logic.ts and final-check.ts PERMITTED_OVERLAP_DAYS.
PERMITTED_OVERLAP_DAYS = "F"


@dataclass(frozen=True)
class Meeting:
    days: str  # e.g. "MW"
    start: int  # minutes after midnight
    end: int
    # round 2 review (2026-10-31, #114): a row of the section that names ANOTHER room keeps it here, with that room's
    # seats (0 = unknown), so the room count pools each meeting in its own room; "" = the section's room (Section.room)
    room: str = ""
    room_capacity: int = 0

    def overlap_days(self, other: "Meeting") -> set[str]:
        """The days both meetings are held at overlapping times (empty when they never overlap)."""
        if not (self.start < other.end and other.start < self.end):
            return set()
        return set(self.days) & set(other.days)

    def overlaps(self, other: "Meeting") -> bool:
        return bool(self.overlap_days(other))


# Round 2 re-review (2026-10-31, #114): the room a meeting carries when nobody typed one for its row (a later row with a
# blank Room cell, or a later row of a dataset stored before meetings kept their rooms). A placeholder, so it never
# pools and never inherits the section's room (policy G: unknown room = no pool). TS twin: rooms.ts NO_ROOM.
NO_ROOM = "TBA"


@dataclass
class Section:
    course: str  # e.g. "95-703"
    section: str  # e.g. "A"
    title: str = ""
    units: int = 12
    mini: str = "F"
    meetings: list[Meeting] = field(default_factory=list)
    capacity: int = 0  # the limit (round 9: the smaller of the max and the room, rooms.section_limit); 0 = unknown / unlimited
    enrolled: int = 0  # seats already taken by students outside this run
    room: str = ""  # optional: sections sharing a room at the same time (cross-listed) share its max
    room_capacity: int = 0  # the room's seats when known (the edited capacity or the room sheet's); 0 = unknown
    max_enrollment: int = 0  # round 9: the Maximum Enrollment as typed, kept on its own; 0 = none typed
    short_name: str = ""  # the office's own short name for the course ("DB", "ML", "ODI": the Master sheet's Students header)

    @property
    def key(self) -> str:
        return f"{self.course} {self.section}"

    def minis(self) -> set[str]:
        return {"1", "2"} if self.mini == "F" else {self.mini}

    def overlap_days(self, other: "Section") -> set[str]:
        """Every day the two sections meet at once (sharing a mini); a Friday among them is permitted."""
        if not self.minis() & other.minis():
            return set()
        return {d for a in self.meetings for b in other.meetings for d in a.overlap_days(b)}

    def conflicts_with(self, other: "Section") -> bool:
        """A time conflict: the sections overlap on a day other than a permitted one (Mon–Thu, a weekend day)."""
        return bool(self.overlap_days(other) - set(PERMITTED_OVERLAP_DAYS))

    def friday_overlap_with(self, other: "Section") -> bool:
        """An overlap the owner permits (on a Friday): reported, never a time conflict."""
        return bool(self.overlap_days(other) & set(PERMITTED_OVERLAP_DAYS))

    @property
    def time_tba(self) -> bool:
        """No meeting time yet (TBA on the sheets): placeable, never a conflict, listed as an unresolved time."""
        return not self.meetings

    @property
    def z_section(self) -> bool:
        """A Z section (2026-11-20, the build plan's section 7): its letter starts with Z (is_z_letter). Derived from the
        letter, never stored. The build never puts a new student in one; a person can still place a student there by
        hand. TS twin: section-kind.ts isZSection."""
        return is_z_letter(self.section)

    def times(self) -> list[Meeting]:
        """The meetings once per time (round 2 re-review, 2026-10-31, #114): two rows at one time in two rooms are two
        meetings for the room count but one time in every display and export. TS twin: timetable.ts distinctTimes."""
        out: dict[tuple[str, int, int], Meeting] = {}
        for m in self.meetings:
            out.setdefault((m.days, m.start, m.end), m)
        return list(out.values())

    def describe_times(self) -> str:
        from .timeparse import fmt_time

        return "; ".join(f"{m.days} {fmt_time(m.start)}-{fmt_time(m.end)}" for m in self.times()) or "TBA"


def is_z_letter(letter: str) -> bool:
    """A Z section's letter (2026-11-20, the build plan's section 7: "never placed automatically, by section letter
    only"): it starts with Z, after the trim and upper-casing ingest already does (kept here for a dataset stored before
    that). Only the letter decides: the room, CMU REMOTE and the Delivery Mode column never do, and a remote section with
    another letter is an ordinary section. TS twin: section-kind.ts isZSection; section-kind.test.mjs runs both."""
    return letter.strip().upper().startswith("Z")


# 2026-11-20 (the build plan's section 7): the end of the needs-attention reason of a request whose course has only Z
# sections. The whole reason reads "95-898 has only Z sections this term (Z1), and the scheduler does not place students
# in Z sections": it never names the student, so Needs attention shows one line per course. TS twin: section-kind.ts.
Z_ONLY = "and the scheduler does not place students in Z sections"


def z_only_reason(course: str, letters: list[str]) -> str:
    """The reason for a request whose course has only Z sections (Z_ONLY)."""
    return f"{course} has only Z sections this term ({', '.join(letters)}), {Z_ONLY}"


def and_join(items: list[str]) -> str:
    """"A", "A and B", "A, B and C"."""
    return items[0] if len(items) == 1 else f"{', '.join(items[:-1])} and {items[-1]}"


def build_may_fill(sec: Section, place_tba: bool = True) -> bool:
    """The one rule for which sections a build may put a new student in (2026-11-20): never a Z section
    (Section.z_section), and, with `place_tba` false (the term answered "no" to "place students in classes with no set
    time?"), never a section with no meeting time (Section.time_tba). Kept rows there stay. TS twin: section-kind.ts
    buildMayFill."""
    return not sec.z_section and (place_tba or not sec.time_tba)


@dataclass
class Student:
    andrew_id: str
    program: str
    name: str = ""
    track: str = ""  # the program code as uploaded, when the mapping changed it (shown in exports; never a rule)


@dataclass
class PlacementGroup:
    """Exactly one of ``courses`` (or exempt). Never expand OR cells into all-required cores."""

    id: str
    courses: tuple[str, ...]
    programs: tuple[str, ...] = ()  # empty = any program that lists a member course


@dataclass(frozen=True)
class SoftConstraint:
    """Conflict-sheet note that should nudge the solver, never block a feasible seat.

    ``avoid_if``: prefer not to put the student in ``avoid_sections`` when they
    already take one of ``if_courses`` (e.g. skip 94-700 B1/H2 if in 90-707 / 90-711).
    """

    kind: str
    avoid_sections: tuple[str, ...]
    if_courses: tuple[str, ...]
    text: str
    programs: tuple[str, ...] = ()


# Prefix of the reason on an Unplaced row whose "course A or course B" choice nobody has recorded.
# The engine never picks for the user, and never retries these rows.
NEEDS_CHOICE = "choice needed"
# Erin's pick "either, fill by seats": the engine places each student in whichever option has seats (per student,
# never stored as a course). Build stays blocked until she presses it, like any other pick.
FILL_BY_SEATS = "ANY"
# Erin's mark "neither": no option has sections this term. Build proceeds; the gap is recorded as a placement issue.
NEITHER_OFFERED = "NONE"
NEITHER_REASON = "neither option offered"

# 2026-11-20 (the owner, either-or defaults and exemptions, confirmed): for a MULTI-COURSE either-or cell the default is
# the FIRST course in the cell, applied with no asking (Dataset.required_courses adds it for an undecided group). What a
# student marked EXEMPT in such a cell takes is the saved answer for that CELL (Dataset.exempt_rules, exempt_rule_key ->
# one of these): EXEMPT_WHOLE = exempt from the whole requirement (no course, the pre-2026-11-20 rule);
# EXEMPT_FIRST_ONLY = skip the named course and move UP to one of the remaining courses (group_state "remaining",
# spread by the engine EVENLY over the remaining members, after a preference; engine._evenest). Single-course
# requirements are unchanged (exempt = no course). Unanswered falls back to EXEMPT_WHOLE here; the build's question is
# what asks for the answer.
EXEMPT_WHOLE = "whole"
EXEMPT_FIRST_ONLY = "first_only"
EXEMPT_RULES = (EXEMPT_WHOLE, EXEMPT_FIRST_ONLY)

# 2026-11-20 (the owner, "how the saved exempt answer is decided"): the answer is tied to the program AND the cell's exact
# course list, in cell order: "MSISPM|90-707;90-711;90-777". A program with two multi-course cells has two answers. When
# the Curriculum map changes a cell (a course added, removed or moved), its key changes, the saved answer no longer
# applies and the build asks again; a cell whose courses are unchanged keeps its answer. A saved key for a cell no longer
# in the map stays stored but never applies to another cell. TS twin: final-check.ts exemptRuleKey / parseExemptRuleKey;
# tests/fixtures/either_or_vectors.json pins the format for both.
EXEMPT_KEY_SEP = "|"
EXEMPT_COURSE_SEP = ";"
EXEMPT_KEY_PROGRAM_MAX = 40
EXEMPT_KEY_COURSE_MAX = 20
EXEMPT_KEY_COURSES_MAX = 12
EXEMPT_KEY_MAX = 300


def exempt_rule_key(program: str, courses) -> str:
    """The saved exempt answer's key for one program's either-or cell: the program, "|", then the cell's courses in cell
    order joined by ";". TS twin: final-check.ts exemptRuleKey."""
    return f"{program}{EXEMPT_KEY_SEP}{EXEMPT_COURSE_SEP.join(courses)}"


def parse_exempt_rule_key(key) -> tuple[str, tuple[str, ...]] | None:
    """(program, cell courses) for a well-formed key, else None. Split at the LAST "|" (a course never holds one): a
    program of 1-40 characters, then 2-12 courses of 1-20 characters each (a single-course requirement never has an
    answer), the whole at most 300 characters, no blank part. TS twin: final-check.ts parseExemptRuleKey."""
    if not isinstance(key, str) or not key or len(key) > EXEMPT_KEY_MAX or EXEMPT_KEY_SEP not in key:
        return None
    program, _, rest = key.rpartition(EXEMPT_KEY_SEP)
    courses = tuple(rest.split(EXEMPT_COURSE_SEP))
    if not program.strip() or len(program) > EXEMPT_KEY_PROGRAM_MAX:
        return None
    if not 2 <= len(courses) <= EXEMPT_KEY_COURSES_MAX:
        return None
    if any(not c.strip() or len(c) > EXEMPT_KEY_COURSE_MAX for c in courses):
        return None
    return program, courses

# 2026-11-05 (the owner's rule: every term is read from its own files): there is no built-in list of "stats / econ /
# python" groups. Choice groups come from this term's Curriculum Map choice cells and Conflict Sheets OR notes, each for
# the programs that list it (school_bundle._groups_from_choices); a dataset with none has none.

# A placements key for one Master cell (a Students-tab column or an exemption / placement tab), resolved per program by
# Dataset.course_marks: "course_90-711" -> "EXEMPT", the course itself ("90-711": the cell placed the student in that
# course), or another course (a replacement for the column's course). TS twin: final-check.ts COURSE_MARK.
COURSE_MARK = "course_"


def group_for_course(course: str, groups: list["PlacementGroup"]) -> PlacementGroup | None:
    for g in groups:
        if course in g.courses:
            return g
    return None


@dataclass
class Program:
    name: str
    core_courses: list[str] = field(default_factory=list)
    core_unit_target: int = 0
    elective_units: int = 0
    advisor_emails: str = ""
    director_emails: str = ""
    # #111: the Conflict Sheets tab the office keeps this program on; the export names its tab with it. "" when no
    # file named a tab (a program from the Curriculum map alone, synthetic data, an older dataset).
    sheet: str = ""


@dataclass
class Dataset:
    sections: dict[str, Section]  # by section key
    students: dict[str, Student]  # by andrew id
    programs: dict[str, Program]
    exemptions: dict[str, set[str]]  # andrew id -> exempted course numbers
    placements: dict[str, dict[str, str]] = field(default_factory=dict)  # andrew id -> group id -> course or EXEMPT
    placement_groups: list[PlacementGroup] = field(default_factory=list)
    soft_constraints: list[SoftConstraint] = field(default_factory=list)
    # round 9: the sections were read by load_sections (the validate op), so a section with no max_enrollment has
    # none typed; dataset JSON's `records_max` (webapi.dataset_to_json), missing on every upload before round 9
    records_max: bool = False
    # round 11: the Room capacity sheet as converted ([(room as typed, seats)]; dataset JSON's `rooms`), so a room
    # recommendation (room_moves.py) can offer a room no section uses. Empty on datasets uploaded without a sheet.
    rooms: list[tuple[str, int]] = field(default_factory=list)
    # PR 4b-1 (Codex review, #144): the rooms' seats before Erin's decisions moved any meeting (occupancy.room_seats of
    # the uploaded dataset; room_moves.apply_decisions sets it on the dataset it answers). A decision changes one
    # meeting's room and never another room's seats: when two rows give a room different seats the smaller counts
    # (round 2), and moving out the row that typed it must not hand the room's other classes more seats. Engine-only:
    # never written to JSON. Empty: no decision applied.
    room_seats_before: dict[str, int] = field(default_factory=dict)
    # 2026-11-20 (the build plan 4): a student's preferred course or section per requirement, from a Master tab named
    # with "preference" (andrew id -> ["90-711", "90-711 B", ...]). Read only through preferences.apply_preferences and
    # preferences.wished_sections; never a placement on its own. Dataset JSON's `preferences`, only when not empty.
    preferences: dict[str, list[str]] = field(default_factory=dict)
    # 2026-11-20 (the owner, either-or defaults and exemptions): the saved answer, per program AND cell, to "does a
    # student marked exempt in this multi-course either-or cell take NONE of the courses or only skip the named course
    # and move up to one of the others?" (exempt_rule_key(program, cell courses) -> EXEMPT_WHOLE / EXEMPT_FIRST_ONLY).
    # group_state reads the key of the student's own program and the group's courses; a cell with no entry (never
    # answered, or the map changed its courses) falls back to EXEMPT_WHOLE and the build asks. Dataset JSON's
    # `exempt_rules`, only when not empty. TS twin: Dataset.exemptRules.
    exempt_rules: dict[str, str] = field(default_factory=dict)
    # 2026-11-19 (issue #67): sections_for's index, built on its first call: (the sections dict it was built for, that
    # dict's size and last key then, course -> its section keys in section order). Engine-only: never written to JSON,
    # never compared, and a copy made with dataclasses.replace starts without one.
    _by_course: tuple | None = field(default=None, init=False, repr=False, compare=False)

    def sections_for(self, course: str) -> list[Section]:
        """The course's sections in section order, a new list each call. Read from an index built once (issue #67:
        every call scanned and sorted every section, 245,000 times in one build of the 3,765-student synthetic term).
        The index is built again when `sections` is another dict, or a section was added to it or taken out of it (its
        size or its last key changed). It holds keys, so a section replaced under its own key is read as it is now."""
        secs = self.sections
        stamp = (len(secs), next(reversed(secs), None))
        index = self._by_course
        if index is None or index[0] is not secs or index[1] != stamp:
            found: dict[str, list[tuple[str, str]]] = {}
            for key, s in secs.items():
                found.setdefault(s.course, []).append((s.section, key))
            # by section letter only, as the scan sorted them (two keys with one letter keep the dict's order)
            by_course = {c: [key for _letter, key in sorted(pairs, key=lambda p: p[0])] for c, pairs in found.items()}
            index = self._by_course = (secs, stamp, by_course)
        return [secs[key] for key in index[2].get(course, ())]

    def courses(self) -> dict[str, list[Section]]:
        out: dict[str, list[Section]] = {}
        for s in sorted(self.sections.values(), key=lambda s: s.key):
            out.setdefault(s.course, []).append(s)
        return out

    def course_title(self, course: str) -> str:
        for s in self.sections_for(course):
            if s.title:
                return s.title
        return ""

    def groups_for(self, program: str) -> list[PlacementGroup]:
        """This term's choice groups for one program: a group named for the program (or for no program) that the
        program's curriculum lists two or more members of. Another program's OR never applies (an HCA "90-819 or
        95-888" note is not AIM's), and a single listed member (MS-DA's 90-777) stays a definite core.

        Round 5 (review, 2026-11-22): one requirement per program and set of courses, as the convert reads them now
        (school_bundle._groups_from_choices). A dataset saved before that holds a group for each listing of a repeated
        cell ("Python 2 or DFP (90-819; 95-888)", then "DFP or Python 2 (95-888; 90-819)"), and each undecided group
        added its first course (required_courses), so the build placed a student in both courses of one cell. The
        program now reads such a cell once, as listed first: a later group with the same set of courses is left out
        (repeated_groups names it). The groups stay as saved, with their order and their programs, so every other
        program reads them as before: nothing is merged across programs. TS twin: final-check.ts groupsFor."""
        prog = self.programs.get(program)
        cores = set(prog.core_courses) if prog else set()
        out: list[PlacementGroup] = []
        seen: set[frozenset[str]] = set()
        for g in self.placement_groups:
            if (not g.programs or program in g.programs) and len(cores & set(g.courses)) >= 2:
                if frozenset(g.courses) not in seen:
                    seen.add(frozenset(g.courses))
                    out.append(g)
        return out

    def repeated_groups(self) -> list[tuple[str, PlacementGroup, PlacementGroup]]:
        """Round 5 (review, 2026-11-22): (program, the group it reads, a later group with the same set of courses that
        groups_for leaves out) for every such pair, programs in dataset order and groups in their saved order. Empty for
        every dataset the convert writes now. TS twin: final-check.ts repeatedGroups."""
        out = []
        for name, prog in self.programs.items():
            cores = set(prog.core_courses)
            first: dict[frozenset[str], PlacementGroup] = {}
            for g in self.placement_groups:
                if (not g.programs or name in g.programs) and len(cores & set(g.courses)) >= 2:
                    if frozenset(g.courses) in first:
                        out.append((name, first[frozenset(g.courses)], g))
                    else:
                        first[frozenset(g.courses)] = g
        return out

    def sets_for(self, andrew_id: str) -> list[PlacementGroup]:
        """The one definition of "an either-or set that applies to this student", used by the validators and Mark final
        (2026-11-20, the build plan 3.6): the program's own groups (groups_for), plus each other term group where the
        program's curriculum lists exactly one member and the student's Master marks cross inside the group (a mark
        under one member's column whose value is another member). That cross is what an answered "the Curriculum map
        lists one course, the sheet another" question writes (MS-DA: course_90-777 = 90-711, or course_90-711 = 90-777).
        required_courses, group_state and replacements do not read it: nothing a build requires changes."""
        st = self.students.get(andrew_id)
        if st is None:
            return []
        own = self.groups_for(st.program)
        prog = self.programs.get(st.program)
        cores = set(prog.core_courses) if prog else set()
        marks = self.course_marks(andrew_id)
        out = list(own)
        for g in self.placement_groups:
            if g in own or len(cores & set(g.courses)) != 1:
                continue
            if any(m in g.courses and m != c for c, m in marks.items() if c in g.courses):
                out.append(g)
        return out

    def course_marks(self, andrew_id: str) -> dict[str, str]:
        """The student's Master cells by column course (COURSE_MARK keys): "EXEMPT", the course, or a replacement."""
        return {k[len(COURSE_MARK):]: str(v).strip() for k, v in self.placements.get(andrew_id, {}).items()
                if k.startswith(COURSE_MARK) and str(v).strip()}

    def exempt_courses(self, andrew_id: str) -> set[str]:
        """The courses the files mark EXEMPT for this student (exemption tabs and Students-tab cells), nothing else."""
        marks = self.course_marks(andrew_id)
        return set(self.exemptions.get(andrew_id, set())) | {c for c, m in marks.items() if m.upper() == "EXEMPT"}

    def freed_courses(self, andrew_id: str) -> list[str]:
        """The courses whose units the student's exemptions free (metrics.student_report; review, 2026-11-21): every
        course listed as exempt, except one whose every cell the student still takes a course of: moved off it under
        EXEMPT_FIRST_ONLY (group state "remaining") or a member pick deciding the cell ("pick"). There the requirement is
        met by the other course, so counting the exempt one too would count the requirement twice. A course that also
        sits in a cell the exemption waives (two cells of one program sharing it, one answered "All of them") still
        frees its units: that cell has no course to count. Sorted. TS twin: units.ts freedCourses."""
        exempt = sorted(self.exemptions.get(andrew_id, set()))
        st = self.students.get(andrew_id)
        if not exempt or st is None:
            return exempt
        states: dict[str, list[str]] = {}  # course -> the state of each of the program's cells that holds it
        for g in self.groups_for(st.program):
            state = self.group_state(andrew_id, g)[0]
            for c in g.courses:
                states.setdefault(c, []).append(state)
        taken = {c for c, cells in states.items() if all(s in ("remaining", "pick") for s in cells)}
        return [c for c in exempt if c not in taken]

    def legacy_group_exemptions(self) -> list[tuple[str, str, tuple[str, ...]]]:
        """(andrew_id, group id, the group's courses) for every exemption a convert from before 2026-11-05 expanded:
        it stored one Master EXEMPT under the choice group's id ("ppm_stats": "EXEMPT") and listed EVERY alternative
        of the group as exempt, so the freed units counted each alternative (three stats courses for one exemption).
        A convert since keeps the one course (COURSE_MARK). Such a stored dataset still reads (group_state honours the
        waiver), but its freed units are over-counted and nobody can tell from the data which alternative the Master
        named: the engine says so on the build (webapi.op_schedule) and the fix is to convert the files again. Empty
        for every dataset converted since, and for any without groups. TS twin: units.ts legacyGroupExemptions."""
        groups = {g.id: g for g in self.placement_groups if len(g.courses) >= 2}
        out: list[tuple[str, str, tuple[str, ...]]] = []
        for aid, mine in self.placements.items():
            exempt = self.exemptions.get(aid, set())
            for key, value in mine.items():
                if key.startswith(COURSE_MARK) or str(value).strip().upper() != "EXEMPT":
                    continue
                g = groups.get(key)
                if g is not None and set(g.courses) <= exempt:
                    out.append((aid, g.id, tuple(g.courses)))
        return sorted(out)

    def exempt_rule_for(self, program: str, courses) -> str:
        """The saved exempt answer for one program's cell (EXEMPT_WHOLE / EXEMPT_FIRST_ONLY), looked up by the exact
        course list (exempt_rule_key). EXEMPT_WHOLE when none is stored for that key: never answered, or the map has
        changed the cell since (the build asks again; until then a multi-course exemption waives the whole requirement
        as it did before 2026-11-20). TS twin: final-check.ts exemptRuleFor."""
        rule = self.exempt_rules.get(exempt_rule_key(program, courses))
        return rule if rule in EXEMPT_RULES else EXEMPT_WHOLE

    def exempt_named(self, andrew_id: str, g: PlacementGroup) -> list[str]:
        """The courses of a multi-course cell the student is marked exempt FROM, in cell order, when the saved answer
        for the cell decides what they take: no member pick, not a group-wide EXEMPT, and at least one course left that
        they are not exempt from. [] otherwise (a single-course requirement, nothing exempt, a pick, or exempt from
        every member: then the answer changes nothing). TS twin: final-check.ts exemptNamed."""
        if len(g.courses) < 2:
            return []
        choice = (self.placements.get(andrew_id, {}).get(g.id) or "").strip()
        if choice.upper() == "EXEMPT" or self.group_state(andrew_id, g)[0] not in ("exempt", "remaining"):
            return []
        exempt = self.exempt_courses(andrew_id)
        named = [c for c in g.courses if c in exempt]
        return named if len(named) < len(g.courses) else []

    def exempt_rule_questions(self, programs=None) -> list[tuple[str, str, tuple[str, ...], list[tuple[str, int]]]]:
        """The facts behind the build's exempt question (2026-11-20, the owner): for each program in `programs` (None or
        empty = every program) and each of its multi-course cells with no saved answer for its exact key, the students
        whose answer matters (exempt_named) and which course each is exempt from. One row per (program, cell) that
        needs an answer: (key, program, cell courses, [(named course, students)] in cell order). Programs in dataset
        order, cells in groups_for order. TS twin: exempt-rule.ts cellsNeedingExemptRule."""
        scope = set(programs or ())
        out = []
        for name in self.programs:
            if scope and name not in scope:
                continue
            for g in self.groups_for(name):
                if len(g.courses) < 2:
                    continue
                key = exempt_rule_key(name, g.courses)
                if self.exempt_rules.get(key) in EXEMPT_RULES:
                    continue
                counts: dict[str, int] = {}
                for aid, st in self.students.items():
                    if st.program != name:
                        continue
                    for c in self.exempt_named(aid, g):
                        counts[c] = counts.get(c, 0) + 1
                if counts:
                    out.append((key, name, tuple(g.courses), [(c, counts[c]) for c in g.courses if c in counts]))
        return out

    def group_state(self, andrew_id: str, g: PlacementGroup) -> tuple[str, str]:
        """How one of the student's choice groups is settled: ("pick", course), ("replaced", course), ("exempt", ""),
        ("remaining", ""), ("any", ""), ("neither", "") or ("", "") when nobody has decided. A member pick (Erin's g.id
        pick, or a Master cell under a member's column naming a member, never a course the student is exempt from) wins.
        Otherwise, for a student marked EXEMPT from a member (2026-11-20, the owner): under EXEMPT_FIRST_ONLY the student
        skips the named course(s) and is distributed over the REMAINING members ("remaining"); under EXEMPT_WHOLE the
        whole requirement is waived ("exempt"). The rule is the saved answer for THIS cell of the student's program
        (exempt_rule_for, keyed by the group's exact course list). The default-to-first for an undecided ("") group is
        applied by required_courses, not here, so a preference the app writes before the build still sees ""
        (preferences.apply_preferences)."""
        exempt = self.exempt_courses(andrew_id)
        marks = self.course_marks(andrew_id)
        choice = (self.placements.get(andrew_id, {}).get(g.id) or "").strip()
        # a member pick names the course outright and wins over an exemption on another member. A pick of a course the
        # student is exempt FROM is not a pick (review, 2026-11-20): the exemption decides, as it did before, so the
        # engine and the TS gate (requirementsOf) never disagree about a requirement nobody places.
        if choice in g.courses and choice not in exempt:
            return "pick", choice
        replaced = ""
        for c in g.courses:
            m = marks.get(c, "")
            if m in g.courses:
                if m not in exempt:
                    return "pick", m
                continue
            if m and m.upper() != "EXEMPT" and not replaced:
                replaced = m
        if choice.upper() == "EXEMPT" or any(c in exempt for c in g.courses):
            remaining = [c for c in g.courses if c not in exempt]
            st = self.students.get(andrew_id)
            if (choice.upper() != "EXEMPT" and remaining
                    and st is not None and self.exempt_rule_for(st.program, g.courses) == EXEMPT_FIRST_ONLY):
                return "remaining", ""
            return "exempt", ""
        if replaced:
            return "replaced", replaced
        if choice == FILL_BY_SEATS:
            return "any", ""
        if choice == NEITHER_OFFERED:
            return "neither", ""
        return "", ""

    def replacements(self, andrew_id: str) -> dict[str, str]:
        """Definite cores a Master cell replaces with another course (column course -> the replacement)."""
        st = self.students[andrew_id]
        prog = self.programs.get(st.program)
        if prog is None:
            return {}
        in_groups = {c for g in self.groups_for(st.program) for c in g.courses}
        return {c: m for c, m in self.course_marks(andrew_id).items()
                if m.upper() != "EXEMPT" and m != c and c in prog.core_courses and c not in in_groups}

    def required_courses(self, andrew_id: str) -> list[str]:
        st = self.students[andrew_id]
        prog = self.programs.get(st.program)
        if prog is None:
            return []
        exempt = self.exempt_courses(andrew_id)
        group_courses: set[str] = set()
        extras: list[str] = []
        for g in self.groups_for(st.program):
            group_courses.update(g.courses)
            state, course = self.group_state(andrew_id, g)
            if state in ("pick", "replaced") and course not in exempt:
                extras.append(course)
            elif state == "":
                # 2026-11-20 (the owner): no exemption, no placement, no pick and no preference -> the student takes the
                # FIRST course in the cell, automatically, with no asking (the map cell order is "first"). A "remaining"
                # or "any" group is spread by the engine (fill_by_seats); an exempt one takes nothing here.
                first = g.courses[0]
                if first not in exempt:
                    extras.append(first)
        replaced = self.replacements(andrew_id)
        extras += [m for m in replaced.values() if m not in exempt]
        cores = [c for c in prog.core_courses if c not in exempt and c not in group_courses and c not in replaced]
        seen = set(cores)
        for c in extras:
            if c not in seen:
                cores.append(c)
                seen.add(c)
        return cores

    def requirements(self, andrew_id: str) -> tuple[list[str], list[PlacementGroup]]:
        """What the student must end up with, each placed or listed as unplaced, the way Mark final counts it, as
        (definite, cells). `definite`: the courses owed as themselves (the program's cores outside its either-or cells,
        a Master replacement, a cell a replacement settles), none the student is exempt from. `cells`: the program's
        cells still owed a course (every state but "exempt" and "replaced"), each met by ANY of its courses, so a course
        that two cells share meets both. required_courses is the build's reading of the same facts: what it asks for
        (a pick, or an undecided cell's first course), not what counts as met. The build's last step reads this, so it
        lists exactly what the gate would call missing (engine._list_unmet). TS twin: final-check.ts requirementsOf;
        tests/fixtures/either_or_vectors.json pins both."""
        st = self.students[andrew_id]
        prog = self.programs.get(st.program)
        if prog is None:
            return [], []
        exempt = self.exempt_courses(andrew_id)
        group_courses: set[str] = set()
        cells: list[PlacementGroup] = []
        extras: list[str] = []
        for g in self.groups_for(st.program):
            group_courses.update(g.courses)
            state, course = self.group_state(andrew_id, g)
            if state == "exempt":
                continue
            if state == "replaced":
                if course not in exempt:
                    extras.append(course)
                continue
            cells.append(g)
        replaced = self.replacements(andrew_id)
        extras += [m for m in replaced.values() if m not in exempt]
        definite = [c for c in prog.core_courses if c not in exempt and c not in group_courses and c not in replaced]
        for c in extras:
            if c not in definite:
                definite.append(c)
        return definite, cells

    def fill_by_seats(self, andrew_id: str) -> list[PlacementGroup]:
        """Groups the engine spreads this student across, each over fill_options: Erin's "either, fill by seats" pick
        (state "any", over every member) and, under EXEMPT_FIRST_ONLY, a student exempt from the named course (state
        "remaining", over the members they are not exempt from). One course per requirement still holds."""
        st = self.students[andrew_id]
        if self.programs.get(st.program) is None:
            return []
        return [g for g in self.groups_for(st.program) if self.group_state(andrew_id, g)[0] in ("any", "remaining")]

    def fill_options(self, andrew_id: str, g: PlacementGroup) -> list[str]:
        """The members the engine may spread this student over for `g`, in cell order: every member for an "either,
        fill by seats" group, the members the student is NOT exempt from for a "remaining" (EXEMPT_FIRST_ONLY) group.
        TS twin: final-check.ts fillOptions."""
        if self.group_state(andrew_id, g)[0] == "remaining":
            exempt = self.exempt_courses(andrew_id)
            return [c for c in g.courses if c not in exempt]
        return list(g.courses)

    def unresolved_placements(self, andrew_id: str) -> list[tuple[str, str]]:
        """(course_label, reason) for required alternative groups with no placement and no exemption, and for the
        groups Erin marked "neither" (no option offered this term): a recorded placement issue, never retried."""
        st = self.students[andrew_id]
        prog = self.programs.get(st.program)
        if prog is None:
            return []
        out: list[tuple[str, str]] = []
        for g in self.groups_for(st.program):
            state, _ = self.group_state(andrew_id, g)
            # 2026-11-20 (the owner): an undecided ("") group is no longer a choice gap: it defaults to the first
            # course (required_courses). "remaining" and "any" are spread by the engine. Only "neither" is left here.
            if state != "neither":
                continue
            label = " or ".join(g.courses)
            out.append((g.courses[0], f"{NEITHER_REASON}: {label} has no sections this term (marked by staff)"))
        return out


def legacy_exemptions_note(ds: "Dataset") -> str:
    """The build warning for Dataset.legacy_group_exemptions ("" when there are none). TS twin: units.ts
    legacyExemptionsLine (the same sentence, so a run's warning and the page's line read alike)."""
    rows = ds.legacy_group_exemptions()
    if not rows:
        return ""
    students = len({aid for aid, _, _ in rows})
    aid, _, courses = rows[0]
    return (f"{students} student{'' if students == 1 else 's'} carry an exemption an older convert expanded to every "
            f"alternative of a choice group (e.g. {aid}: {', '.join(courses)} for one EXEMPT), so their freed units "
            "count each alternative. Convert the term's files again for exact figures.")


# The Build page's words for the two saved exempt answers (TS: exempt-rule.ts EXEMPT_RULE_WHOLE / EXEMPT_RULE_FIRST_ONLY)
EXEMPT_RULE_WORDS = {EXEMPT_WHOLE: "All of them", EXEMPT_FIRST_ONLY: "Just the named course"}


def repeated_groups_notes(ds: "Dataset") -> list[str]:
    """Round 5 (review, 2026-11-22): the build's warning for each repeated cell of a saved dataset
    (Dataset.repeated_groups), one line per program and cell: which listing the build reads, as the convert's own
    warning says it (school_bundle._same_courses_again: "the order listed first is used"). When the listing left out
    carries something the first does not, the line says it is not read, so nothing is decided without a word: a pick a
    student of the program has for it that differs from the first's, and a saved exempt answer that differs from the
    first's while a student of the program is exempt from one of its courses (with no answer for the first, the build's
    question asks for one). A warning, not a question to answer: answering again would be saved for the listing read
    first, and the one left out would differ as before. Converting the files again lists the cell once. TS twin of the
    facts: final-check.ts repeatedGroups."""
    out = []
    for program, first, again in ds.repeated_groups():
        line = (f"{program}: the either-or requirement ({'; '.join(first.courses)}) is listed again as "
                f"({'; '.join(again.courses)}). It is one requirement, so the build reads it once, as listed first: "
                f"{first.courses[0]} is the first course, the one a student takes by default.")
        picks = []
        for aid, st in ds.students.items():
            mine = ds.placements.get(aid, {})
            was, left_out = str(mine.get(first.id) or "").strip(), str(mine.get(again.id) or "").strip()
            if st.program == program and left_out and left_out != was:
                picks.append(f"{aid}: {left_out}")
        if picks:
            line += (f" {len(picks)} student{'' if len(picks) == 1 else 's'} of {program} "
                     f"{'has' if len(picks) == 1 else 'have'} a pick saved for the second listing that the first does "
                     f"not have (e.g. {', '.join(picks[:3])}); it is not read.")
        read = ds.exempt_rules.get(exempt_rule_key(program, first.courses))
        unread = ds.exempt_rules.get(exempt_rule_key(program, again.courses))
        exempt = any(ds.exempt_named(aid, first) for aid, st in ds.students.items() if st.program == program)
        if unread in EXEMPT_RULES and unread != read and exempt:
            first_words = (f'"{EXEMPT_RULE_WORDS[read]}" for the first' if read in EXEMPT_RULES
                           else "none for the first, so the build asks for one")
            line += (f' The saved answer for students exempt in it is "{EXEMPT_RULE_WORDS[unread]}" for the second '
                     f"listing and {first_words}; the second is not read.")
        out.append(line + " Convert the term's files again to list it once.")
    return out


@dataclass
class Unplaced:
    andrew_id: str
    course: str
    reason: str


@dataclass
class Schedule:
    """Result of a run: who is in which section, plus what couldn't be placed."""

    assignments: dict[tuple[str, str], str] = field(default_factory=dict)  # (andrew, course) -> section key
    locked: set[tuple[str, str]] = field(default_factory=set)
    unplaced: list[Unplaced] = field(default_factory=list)
    # round 10 (L1): the stage a build was in when it reached its time limit ("place", "second_pass", "improve", or
    # "balance" since PR 3: balancing has the last seconds to itself and is named only when nothing stopped earlier), or
    # None when it finished (engine.run's deadline)
    stopped_early: str | None = None
    # 2026-11-05 (the Builder's decision 1): the (andrew_id, course) locks of the base that engine.run left to the
    # placement because they met another lock of the same student Monday to Thursday (engine.clashing_locks_to_release);
    # empty for a run without a base. Not written to JSON: the op's warning names them (webapi.op_schedule).
    released_locks: set[tuple[str, str]] = field(default_factory=set)
    # the Builder's room-seat rule (2026-11-06): section key -> (the room's seats, the office's own load) for every
    # section the run let fill past its max up to its room, because the locked rows and prior enrollment had already
    # reached the max (occupancy.Occupancy.raise_to_room); the op's warning reads it. Not written to JSON.
    room_ceilings: dict[str, tuple[int, int]] = field(default_factory=dict)
    # PR 4b-1 (the owner's rules, 2026-11-11; room_moves.py): the engine never moves a room on its own. `room_decisions`:
    # each of Erin's saved decisions the run was given, with what it did (room_moves.DecisionStatus); `moved_dataset`:
    # the dataset with the ones that applied (None when none did; the dataset passed to engine.run is never changed);
    # `room_recommendations`: the moves recommended for the rooms the office's own rows still put past their seats
    # (room_moves.Recommendation, never applied); `room_problems`: the units no recommendation can size; `unfit_rooms`:
    # the rooms no room fits even once every recommendation is taken (room_moves.RoomFlag); `room_flags`: every room
    # still past its seats at the end, with its numbers: the rows a room past its seats keeps (the Master sheet's own
    # placements, rows saved with the room confirmed, rows of students outside its programs) and prior enrollment put it
    # there, and the build added nobody (engine.py, step 7). `fire_limit`: the unprotected locked rows the build moved
    # out of such a room or left for a person (engine.FireOut; narrowed 2026-11-20 to the rows room_keep.protected_pairs
    # does not protect); `fire_outside`: a room the pass took from and left past its seats with students outside the
    # build's programs (engine.FireOutside). The op writes them (webapi.op_schedule).
    room_decisions: list = field(default_factory=list)
    room_recommendations: list = field(default_factory=list)
    room_problems: list = field(default_factory=list)
    unfit_rooms: list = field(default_factory=list)
    fire_limit: list = field(default_factory=list)
    fire_outside: list = field(default_factory=list)
    room_flags: list = field(default_factory=list)
    moved_dataset: "Dataset | None" = None
    # PR 3 (2026-11-10, Parth's decision 1): every student a balancing move put against a conflict-sheet "avoid if" note
    # or into a Friday overlap (evenness ranks above both), as engine.BalanceFlag; the op's warnings and the section
    # report's note name them. Not written to JSON: a stored run read back has none.
    balance_flags: list = field(default_factory=list)
    # PR 3: how many students balancing moved ended with a higher soft cost than before it (a longer day, stacking, a
    # note, a Friday overlap), read on the final schedule (engine._flag_balance_moves); the flagged ones are among them.
    # Not written to JSON.
    balance_costly: int = 0
    # the rows of students outside a rebuild's programs, kept as they were: nobody may move them, so they are part of a
    # section's fixed rows (balance.fixed_loads). Not written to JSON: a stored run's report reads it back from the
    # run's programs (webapi._keep_outside).
    kept_outside: set[tuple[str, str]] = field(default_factory=set)

    def student_sections(self, andrew_id: str) -> dict[str, str]:
        return {c: s for (a, c), s in self.assignments.items() if a == andrew_id}

    def section_counts(self) -> dict[str, int]:
        counts: dict[str, int] = {}
        for key in self.assignments.values():
            counts[key] = counts.get(key, 0) + 1
        return counts

    def copy(self) -> "Schedule":
        return Schedule(dict(self.assignments), set(self.locked), list(self.unplaced))
