"""2026-11-05 (the Builder's decision 1): two locked base rows of one student that meet at once Monday to Thursday are
never both kept. engine.run releases the side that is easier to move (the course with more sections this term; a tie,
the later section key: the clients' sideToMove rule) and places it like any other request, so its answer never carries a
clash the files could avoid; the op's warnings name what was released and kept_locked counts only what stayed locked.
A Friday overlap and two minis at one clock time are no clash and release nothing. Synthetic ids only.
"""
from scheduler.engine import clashing_locks_to_release, run
from scheduler.metrics import hard_conflicts
from scheduler.models import Dataset, Meeting, Program, Schedule, Section, Student
from scheduler.webapi import dataset_to_json, dispatch, schedule_to_json

MW, TR = "MW", "TR"
AM = (9 * 60 + 30, 10 * 60 + 50)
PM = (14 * 60, 15 * 60 + 20)


def sec(course, section, mini, *meetings, capacity=20):
    return Section(course, section, f"Course {course}", 12 if mini == "F" else 6, mini,
                   [Meeting(d, a, b) for d, (a, b) in meetings], capacity, 0)


def ds_of(sections, cores, students):
    return Dataset(sections={s.key: s for s in sections},
                   students={aid: Student(aid, program) for aid, program in students},
                   programs={p: Program(p, list(cores)) for p in {prog for _, prog in students}}, exemptions={})


# 95-873 has two sections (A at MW 9:30, B at TR 2:00); 90-711 has one (A at MW 9:30): the clashing pair A / A
SECTIONS = [sec("95-873", "A", "F", (MW, AM)), sec("95-873", "B", "F", (TR, PM)), sec("90-711", "A", "F", (MW, AM))]
BASE = Schedule({("s0", "95-873"): "95-873 A", ("s0", "90-711"): "90-711 A"}, locked={("s0", "95-873"), ("s0", "90-711")})


def test_the_other_side_is_released_when_only_it_has_a_section_clear_of_the_students_locks():
    """PR #131 review: the clients' "fits" flip (build-schedule-seed.ts releaseLockedClashes). 95-873 has three sections
    but every one meets at the clash time, so none fits around the locked 90-711 A; 90-711 B at TR 2:00 does, so the
    engine releases 90-711 instead of the side with more sections, as the Build dialog would show."""
    sections = [sec("95-873", "A", "F", (MW, AM)), sec("95-873", "B", "F", (MW, AM)), sec("95-873", "C", "F", (MW, AM)),
                sec("90-711", "A", "F", (MW, AM)), sec("90-711", "B", "F", (TR, PM))]
    ds = ds_of(sections, ["95-873", "90-711"], [("s0", "MSPPM")])
    assert clashing_locks_to_release(ds, BASE, {"s0"}) == {("s0", "90-711")}
    sch = run(ds, base=BASE)
    assert sch.released_locks == {("s0", "90-711")}
    assert not hard_conflicts(ds, sch) and not sch.unplaced
    assert sch.student_sections("s0") == {"95-873": "95-873 A", "90-711": "90-711 B"}
    assert sch.locked == {("s0", "95-873")}
    # neither side fits: the plain rule (more sections) stands
    neither = ds_of(sections[:4], ["95-873", "90-711"], [("s0", "MSPPM")])
    assert clashing_locks_to_release(neither, BASE, {"s0"}) == {("s0", "95-873")}


def test_the_side_with_more_sections_is_released_and_placed_elsewhere_the_other_stays_locked():
    ds = ds_of(SECTIONS, ["95-873", "90-711"], [("s0", "MSPPM")])
    assert clashing_locks_to_release(ds, BASE, {"s0"}) == {("s0", "95-873")}
    sch = run(ds, base=BASE)
    assert sch.released_locks == {("s0", "95-873")}, "run records what it released; the op's warning reads it"
    assert not hard_conflicts(ds, sch) and not sch.unplaced
    assert sch.student_sections("s0") == {"95-873": "95-873 B", "90-711": "90-711 A"}
    assert sch.locked == {("s0", "90-711")}, "the released side is the engine's own placement now, not a lock"
    assert BASE.locked == {("s0", "95-873"), ("s0", "90-711")}, "the caller's base is not changed"


def test_a_tie_releases_the_later_key_and_a_release_that_cannot_be_placed_is_needs_attention_not_a_clash():
    one_each = ds_of([sec("95-873", "A", "F", (MW, AM)), sec("90-711", "A", "F", (MW, AM))], ["95-873", "90-711"], [("s0", "MSPPM")])
    assert clashing_locks_to_release(one_each, BASE, {"s0"}) == {("s0", "95-873")}  # "95-873 A" > "90-711 A"
    sch = run(one_each, base=BASE)
    assert not hard_conflicts(one_each, sch)
    assert sch.student_sections("s0") == {"90-711": "90-711 A"} and sch.locked == {("s0", "90-711")}
    assert [(u.andrew_id, u.course) for u in sch.unplaced] == [("s0", "95-873")]
    assert "blocked by 90-711 A (locked)" in sch.unplaced[0].reason


def test_a_friday_overlap_or_two_minis_at_one_clock_time_release_nothing():
    friday = ds_of([sec("95-873", "A", "F", ("F", AM)), sec("95-873", "B", "F", (TR, PM)), sec("90-711", "A", "F", ("F", AM))],
                   ["95-873", "90-711"], [("s0", "MSPPM")])
    assert clashing_locks_to_release(friday, BASE, {"s0"}) == set()
    assert run(friday, base=BASE).locked == BASE.locked
    minis = ds_of([sec("95-873", "A", "1", (MW, AM)), sec("95-873", "B", "F", (TR, PM)), sec("90-711", "A", "2", (MW, AM))],
                  ["95-873", "90-711"], [("s0", "MSPPM")])
    assert clashing_locks_to_release(minis, BASE, {"s0"}) == set()
    assert run(minis, base=BASE).student_sections("s0") == {"95-873": "95-873 A", "90-711": "90-711 A"}


def test_a_student_outside_the_runs_programs_is_left_as_is():
    ds = ds_of(SECTIONS, ["95-873", "90-711"], [("s0", "MSPPM"), ("s1", "MISM")])
    assert clashing_locks_to_release(ds, BASE, {"s1"}) == set(), "s0 is outside the scope: kept as-is, rows and all"
    assert clashing_locks_to_release(ds, BASE, {"s0", "s1"}) == {("s0", "95-873")}


def test_the_schedule_op_warns_what_was_released_and_counts_only_the_kept_locks():
    ds = ds_of(SECTIONS, ["95-873", "90-711"], [("s0", "MSPPM")])
    assignments, unplaced = schedule_to_json(BASE)
    out = dispatch({"op": "schedule", "dataset": dataset_to_json(ds), "settings": {}, "programs": [], "locks": "keep",
                    "assignments": assignments, "unplaced": unplaced})
    assert out["summary"]["hard_conflicts"] == 0 and out["kept_locked"] == 1
    assert ["s0", "95-873", "95-873 B", False] in out["assignments"] and ["s0", "90-711", "90-711 A", True] in out["assignments"]
    line = [w for w in out["warnings"] if "left to the scheduler instead of kept" in w]
    assert line == ["1 locked placement(s) met another locked placement of the same student at once Monday to Thursday and "
                    "were left to the scheduler instead of kept: s0: 95-873 A"]
    assert not any("independent check found time conflicts" in w for w in out["warnings"])
    assert not any("Save anyway" in w for w in out["warnings"])


# 95-701 is the program's only core; 95-702 is an elective the office locked by hand (two sections, A at the clash time)
ELECTIVE = [sec("95-701", "A", "F", (MW, AM)), sec("95-702", "A", "F", (MW, AM)), sec("95-702", "B", "F", (TR, PM))]
ELECTIVE_BASE = Schedule({("s0", "95-701"): "95-701 A", ("s0", "95-702"): "95-702 A"},
                         locked={("s0", "95-701"), ("s0", "95-702")})


def test_a_released_course_the_files_do_not_require_is_placed_in_another_section_of_its_course():
    """PR #131 review (Codex): the placement asks for the files' required courses, so a released elective used to vanish
    (neither placed nor listed). A released row is a request of its own course."""
    ds = ds_of(ELECTIVE, ["95-701"], [("s0", "MSPPM")])
    assert ds.required_courses("s0") == ["95-701"]
    assert clashing_locks_to_release(ds, ELECTIVE_BASE, {"s0"}) == {("s0", "95-702")}
    sch = run(ds, base=ELECTIVE_BASE)
    assert sch.released_locks == {("s0", "95-702")}
    assert not hard_conflicts(ds, sch) and not sch.unplaced
    assert sch.student_sections("s0") == {"95-701": "95-701 A", "95-702": "95-702 B"}
    assert sch.locked == {("s0", "95-701")}
    # the op returns the row too (the Build pages read the engine's answer, never the rows they sent)
    assignments, unplaced = schedule_to_json(ELECTIVE_BASE)
    out = dispatch({"op": "schedule", "dataset": dataset_to_json(ds), "settings": {}, "programs": [], "locks": "keep",
                    "assignments": assignments, "unplaced": unplaced})
    assert ["s0", "95-702", "95-702 B", False] in out["assignments"] and out["kept_locked"] == 1


def test_a_released_course_the_files_do_not_require_with_no_fitting_section_is_listed_unplaced_with_the_clash_named():
    ds = ds_of(ELECTIVE[:2], ["95-701"], [("s0", "MSPPM")])  # 95-702 A only: "95-702 A" > "95-701 A", the tie rule
    assert clashing_locks_to_release(ds, ELECTIVE_BASE, {"s0"}) == {("s0", "95-702")}
    sch = run(ds, base=ELECTIVE_BASE)
    assert not hard_conflicts(ds, sch)
    assert sch.student_sections("s0") == {"95-701": "95-701 A"} and sch.locked == {("s0", "95-701")}
    assert [(u.andrew_id, u.course) for u in sch.unplaced] == [("s0", "95-702")]
    assert "blocked by 95-701 A (locked)" in sch.unplaced[0].reason
    # a student outside the run's scope keeps both rows as they are: nothing released, nothing asked for
    both = ds_of(ELECTIVE, ["95-701"], [("s0", "MSPPM"), ("s1", "MISM")])
    kept = run(both, base=ELECTIVE_BASE, programs={"MISM"})
    assert kept.released_locks == set() and kept.student_sections("s0") == {"95-701": "95-701 A", "95-702": "95-702 A"}


def test_a_z_section_counts_neither_in_the_section_count_nor_as_a_section_that_fits():
    """2026-11-20 (the build plan's section 7): the pair build-schedule-seed.test.mjs pins on the clients. A has 1 (W)
    and Z1 (M, clear of B 1); B has 1 and 2, both W at the clash time. Counting Z1 the two tied, B was picked and A then
    released because only Z1 "fit". A Z section is never an alternate, so B has more sections, neither side fits, and B
    is released."""
    w, m = ("W", (930, 1010)), ("M", (600, 680))
    ds = ds_of([sec("A", "1", "F", w), sec("A", "Z1", "F", m), sec("B", "1", "F", w), sec("B", "2", "F", w)], ["A", "B"],
               [("s0", "MISM")])
    base = Schedule({("s0", "A"): "A 1", ("s0", "B"): "B 1"}, locked={("s0", "A"), ("s0", "B")})
    assert clashing_locks_to_release(ds, base, {"s0"}) == {("s0", "B")}
    sch = run(ds, base=base)
    assert sch.assignments[("s0", "A")] == "A 1" and ("s0", "B") not in sch.assignments
    assert not hard_conflicts(ds, sch) and [u.course for u in sch.unplaced] == ["B"]
