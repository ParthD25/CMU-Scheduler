"""The owner's rules of 2026-11-05: a Friday overlap is permitted (Mon–Thu stays a time conflict), a TBA offering is a
placeable section with no time, and a required course is never placed on top of a locked alternative of it."""
import io

from scheduler.engine import run
from scheduler.ingest import load_sections
from scheduler.metrics import friday_overlaps, hard_conflicts, unresolved_times
from scheduler.models import Dataset, Meeting, Program, Schedule, Section, Student


def _two(meetings_a, meetings_b, mini_a="F", mini_b="F"):
    return (Section("90-711", "A", "", 12, mini_a, list(meetings_a)),
            Section("90-777", "A", "", 12, mini_b, list(meetings_b)))


def test_friday_overlap_is_permitted_and_reported_mon_to_thu_is_not():
    fri = Meeting("F", 930, 1010)
    a, b = _two([Meeting("MW", 570, 650), fri], [Meeting("TR", 570, 650), fri])  # the MS-DA case
    assert not a.conflicts_with(b) and a.friday_overlap_with(b)
    for day in "MTWR":
        x, y = _two([Meeting(day, 600, 680)], [Meeting(day, 620, 700)])
        assert x.conflicts_with(y) and not x.friday_overlap_with(y), day
    # mini "F" is the full semester, not Friday: two full-semester Thursday classes still clash
    x, y = _two([Meeting("R", 600, 680)], [Meeting("R", 620, 700)])
    assert x.mini == "F" and x.conflicts_with(y)
    # different minis never overlap, Friday or not
    x, y = _two([fri], [fri], "1", "2")
    assert not x.overlap_days(y)


def _ds(sections, cores, n=3):
    students = {f"s{i}": Student(f"s{i}", "MS-DA") for i in range(n)}
    return Dataset(sections={s.key: s for s in sections}, students=students,
                   programs={"MS-DA": Program("MS-DA", cores)}, exemptions={})


def test_engine_places_across_a_friday_overlap_and_counts_it_apart():
    fri = Meeting("F", 930, 1010)
    a, b = _two([Meeting("MW", 570, 650), fri], [Meeting("TR", 570, 650), fri])
    ds = _ds([a, b], ["90-711", "90-777"])
    ds.programs["MS-DA"].core_courses = ["90-777", "95-999"]
    ds.sections["95-999 A"] = Section("95-999", "A", "", 12, "F", [Meeting("MW", 570, 650), fri])
    sch = run(ds)
    assert not sch.unplaced, sch.unplaced
    assert not hard_conflicts(ds, sch)
    assert len(friday_overlaps(ds, sch)) == 3


def test_engine_still_prefers_a_section_without_a_friday_overlap():
    fri = Meeting("F", 930, 1010)
    ds = _ds([Section("90-777", "A", "", 12, "F", [Meeting("TR", 570, 650), fri]),
              Section("95-999", "A", "", 12, "F", [Meeting("MW", 570, 650), fri]),
              Section("95-999", "B", "", 12, "F", [Meeting("MW", 570, 650), Meeting("F", 600, 680)])],
             ["90-777", "95-999"], n=1)
    sch = run(ds)  # one student: no balance to weigh against, so the Friday overlap is avoided
    assert not friday_overlaps(ds, sch)
    assert sch.student_sections("s0")["95-999"] == "95-999 B"


def test_engine_never_places_a_weekday_overlap_even_with_alternatives():
    ds = _ds([Section("90-777", "A", "", 12, "F", [Meeting("TR", 570, 650)]),
              Section("95-999", "A", "", 12, "F", [Meeting("T", 600, 680)]),
              Section("95-999", "B", "", 12, "F", [Meeting("R", 560, 600)])],
             ["90-777", "95-999"])
    sch = run(ds)
    assert not hard_conflicts(ds, sch)
    assert len(sch.unplaced) == 3  # both 95-999 sections clash Mon–Thu with the only 90-777: left unplaced, not forced


def test_a_tba_offering_is_placed_never_clashes_and_is_listed():
    secs = load_sections(io.StringIO(
        "course,section,title,units,days,start,end,mini,capacity\n"
        "93-861,A,Capstone,12,TBA,,,F,40\n"
        "90-777,A,Stats,12,MW,9:30AM,10:50AM,F,40\n"
    ))
    assert secs["93-861 A"].meetings == [] and secs["93-861 A"].time_tba
    assert secs["93-861 A"].capacity == 40 and secs["93-861 A"].describe_times() == "TBA"
    ds = _ds(list(secs.values()), ["93-861", "90-777"])
    sch = run(ds)
    assert not sch.unplaced
    assert not hard_conflicts(ds, sch)
    assert len(unresolved_times(ds, sch)) == 3


def test_a_tba_row_beside_a_timed_row_keeps_the_time():
    secs = load_sections(io.StringIO(
        "course,section,title,units,days,start,end,mini\n"
        "93-861,A,Capstone,12,TBA,,,F\n"
        "93-861,A,Capstone,12,M,6:00PM,8:50PM,F\n"
        "93-862,A,Other,12,M,6:00PM,8:50PM,F\n"
        "93-862,A,Other,12,TBA,,,F\n"
    ))
    assert secs["93-861 A"].meetings == [Meeting("M", 1080, 1250)]
    assert secs["93-862 A"].meetings == [Meeting("M", 1080, 1250)]


def test_a_blank_day_is_still_an_error():
    from scheduler.ingest import ImportReport

    rep = ImportReport()
    secs = load_sections(io.StringIO("course,section,days,start,end\n93-861,A,,,\n"), rep)
    assert not secs and rep.errors


def test_without_a_group_in_this_terms_files_a_locked_90_711_does_not_block_ms_da_90_777():
    # 2026-11-05: MS-DA's curriculum lists 90-777 alone, so no 90-711 / 90-777 choice is invented; the Master's 90-711
    # stays locked and 90-777 is placed too (the Friday overlap is allowed). The guard for a locked member of the
    # student's OWN group is tests/test_exemption_edges.py.
    fri = Meeting("F", 930, 1010)
    a = Section("90-711", "A", "", 12, "F", [Meeting("MW", 570, 650), fri])
    b = Section("90-777", "A", "", 12, "F", [Meeting("TR", 570, 650), fri])
    ds = _ds([a, b], ["90-777"])
    base = Schedule()
    base.assignments[("s0", "90-711")] = "90-711 A"
    base.locked.add(("s0", "90-711"))
    sch = run(ds, base=base)
    assert sch.student_sections("s0") == {"90-711": "90-711 A", "90-777": "90-777 A"}
    assert not [u for u in sch.unplaced if u.andrew_id == "s0"]
    assert not hard_conflicts(ds, sch) and friday_overlaps(ds, sch) == [("s0", "90-711 A", "90-777 A")]


def test_the_move_preview_spans_a_tba_section_without_failing():
    # PR #131 review (Codex): a TBA offering has no day to span; the preview used to raise on max() of nothing
    from scheduler.webapi import _day_span

    tba = Section("93-861", "A", "", 12, "F", [])
    timed = Section("90-777", "A", "", 12, "F", [Meeting("MW", 570, 650)])
    assert _day_span([timed, tba], tba, 480) == ("No meeting time (TBA)", False)
    assert _day_span([tba, timed], timed, 480)[1] is False


def test_a_timed_row_after_a_tba_placeholder_keeps_its_max_and_enrollment():
    # PR #131 review (Codex): the timed row defines the section; the placeholder's own numbers fill what it leaves blank
    secs = load_sections(io.StringIO(
        "course,section,title,units,days,start,end,mini,capacity,enrolled,room\n"
        "93-861,A,Capstone,12,TBA,,,F,,,\n"
        "93-861,A,Capstone,12,M,6:00PM,8:50PM,F,20,5,HBH 1002\n"
        "93-862,A,Other,12,TBA,,,F,40,,\n"
        "93-862,A,Other,12,M,6:00PM,8:50PM,F,,,\n"
        "93-863,A,Zero,12,TBA,,,F,5,5,\n"
        "93-863,A,Zero,12,M,6:00PM,8:50PM,F,5,0,\n"
    ))
    a, b, z = secs["93-861 A"], secs["93-862 A"], secs["93-863 A"]
    assert a.meetings == [Meeting("M", 1080, 1250)] and a.capacity == 20 and a.enrolled == 5 and a.room == "HBH 1002"
    assert b.meetings == [Meeting("M", 1080, 1250)] and b.capacity == 40  # the placeholder's max, kept
    assert z.enrolled == 0 and z.capacity == 5  # a typed 0 on the timed row is a value, not a blank (PR #131 review)


def test_the_limit_is_recomputed_after_a_placeholder_lends_its_max_or_room_seats():
    # PR #131 review (Bugbot): the limit is the smaller of the max and the room's seats once both are known
    secs = load_sections(io.StringIO(
        "course,section,days,start,end,capacity,room_capacity\n"
        "93-861,A,TBA,,,40,\n"
        "93-861,A,M,6:00PM,8:50PM,,30\n"
        "93-862,A,TBA,,,,30\n"
        "93-862,A,M,6:00PM,8:50PM,40,\n"
    ))
    a, b = secs["93-861 A"], secs["93-862 A"]
    assert (a.max_enrollment, a.room_capacity, a.capacity) == (40, 30, 30)
    assert (b.max_enrollment, b.room_capacity, b.capacity) == (40, 30, 30)
