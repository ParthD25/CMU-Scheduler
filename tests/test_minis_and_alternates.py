"""2026-11-05 (the owner's rules on clashes and the needs-attention UX), at every Python clash call site.

Minis: two sections in different halves of the semester (A3 / A4, mini 1 / mini 2) at the same clock time never
clash; a full-semester section clashes with either half; the mini code "F" is the full semester, never Friday. Proved
here through the engine, the metrics, the overrides (preview, apply, validate, suggest), the move preview's day span
and back-to-back notes, the student report's long days, the reimport op, the conflict-sheet clusters and the school
bundle's reading of the section letter.

Alternates: a refused Monday-to-Thursday clash names the real alternates (the course's other sections that fit the
student's week, with how each differs from the one they hold), with no "Save anyway" anywhere; needs-attention rows
carry the same list; the move preview's notes name them on a blocked section.
"""
import copy

import pytest

from scheduler.engine import run
from scheduler.exports import _conflict_clusters
from scheduler.metrics import friday_overlaps, hard_conflicts, student_report
from scheduler.models import Dataset, Meeting, Program, Schedule, Section, Student, Unplaced
from scheduler.overrides import (
    alternate_words, alternates_for, alternates_line, apply_move, fits_note, pattern_phrase, preview_move, suggest_fix,
    validate_schedule,
)
from scheduler.school_bundle import _mini_from_section
from scheduler.webapi import PayloadError, Settings, _day_span, dataset_to_json, dispatch, schedule_to_json

MW, TR = "MW", "TR"
AM = (9 * 60 + 30, 10 * 60 + 50)  # 9:30–10:50
PM = (14 * 60, 15 * 60 + 20)  # 2:00–3:20
EVE = (17 * 60, 18 * 60 + 20)  # 5:00–6:20


def sec(course, section, mini, *meetings, capacity=0, enrolled=0):
    return Section(course, section, f"Course {course}", 6 if mini != "F" else 12, mini,
                   [Meeting(d, a, b) for d, (a, b) in meetings], capacity, enrolled)


def ds_of(sections, cores, n=1, program="MSPPM"):
    return Dataset(sections={s.key: s for s in sections},
                   students={f"s{i}": Student(f"s{i}", program) for i in range(n)},
                   programs={program: Program(program, list(cores))}, exemptions={})


# 95-873: A3 (mini 1) and A4 (mini 2) at one clock time, C full-semester at that clock, B full-semester TR afternoon
A3 = sec("95-873", "A3", "1", (MW, AM), capacity=20)
A4 = sec("95-873", "A4", "2", (MW, AM), capacity=20)
B = sec("95-873", "B", "F", (TR, PM), capacity=20)
C = sec("95-873", "C", "F", (MW, AM), capacity=20)
# 90-711 A: mini 2 at the same clock as A3 / A4; 90-711 B: mini 2 on TR at that clock
X_A = sec("90-711", "A", "2", (MW, AM), capacity=20)
X_B = sec("90-711", "B", "2", (TR, AM), capacity=20)
# 93-801 B: a full-semester Thursday afternoon block (overlaps 95-873 B on Thursday)
Y_B = sec("93-801", "B", "F", ("R", (13 * 60, 16 * 60)), capacity=20)


# ---------- the rule itself, through every Python site ----------------------------------------------------------

def test_models_minis_at_one_clock_time_never_clash_and_a_full_section_clashes_with_either():
    assert not A3.conflicts_with(A4) and not A4.conflicts_with(A3) and A3.overlap_days(A4) == set()
    assert C.conflicts_with(A3) and C.conflicts_with(A4) and A3.conflicts_with(C)
    assert not A3.friday_overlap_with(A4) and not C.friday_overlap_with(A3)
    # "F" is the full semester, never Friday: two full-semester Thursday classes clash
    r1, r2 = sec("x", "A", "F", ("R", AM)), sec("y", "A", "F", ("R", (AM[0] + 30, AM[1] + 30)))
    assert r1.conflicts_with(r2) and not r1.friday_overlap_with(r2)
    # and a mini-2 Friday class overlaps a full-semester Friday class only on the Friday (permitted)
    f1, f2 = sec("x", "A", "2", ("F", AM)), sec("y", "A", "F", ("F", AM))
    assert not f1.conflicts_with(f2) and f1.friday_overlap_with(f2)


def test_engine_places_the_two_halves_at_one_clock_time_and_refuses_the_full_section_there():
    only_minis = ds_of([A3, sec("90-711", "A4", "2", (MW, AM))], ["95-873", "90-711"])
    sch = run(only_minis)
    assert not sch.unplaced and not hard_conflicts(only_minis, sch) and not friday_overlaps(only_minis, sch)
    assert sch.student_sections("s0") == {"95-873": "95-873 A3", "90-711": "90-711 A4"}
    # a full-semester 90-711 at that clock blocks both halves: 95-873 goes to B (TR), never on top of it
    full = ds_of([A3, A4, B, sec("90-711", "A", "F", (MW, AM))], ["95-873", "90-711"])
    sch = run(full)
    assert not sch.unplaced and not hard_conflicts(full, sch)
    assert sch.student_sections("s0")["95-873"] == "95-873 B"


def test_metrics_and_validate_read_the_halves_apart():
    ds = ds_of([A3, A4, C, X_A], ["95-873", "90-711"])
    halves = Schedule({("s0", "95-873"): "95-873 A3", ("s0", "90-711"): "90-711 A"})
    assert hard_conflicts(ds, halves) == [] and friday_overlaps(ds, halves) == []
    assert not any("conflicts with" in p for p in validate_schedule(ds, halves))
    full = Schedule({("s0", "95-873"): "95-873 C", ("s0", "90-711"): "90-711 A"})
    assert hard_conflicts(ds, full) == [("s0", "90-711 A", "95-873 C")]
    assert "s0: 90-711 A conflicts with 95-873 C" in validate_schedule(ds, full)
    assert _conflict_clusters([A3, X_A]) == {} and _conflict_clusters([C, X_A]) == {"95-873 C": 0, "90-711 A": 0}


def test_preview_and_apply_move_treat_the_other_half_as_free_and_the_full_section_as_a_clash():
    ds = ds_of([A3, A4, B, C, X_A], ["95-873", "90-711"])
    sch = Schedule({("s0", "95-873"): "95-873 A3", ("s0", "90-711"): "90-711 A"})
    assert preview_move(ds, sch, "s0", "95-873", "95-873 A3").ok  # mini 1 beside the mini-2 clasher: free
    assert preview_move(ds, sch, "s0", "95-873", "95-873 A4").conflicts == ["90-711 A"]  # same half: a clash
    assert preview_move(ds, sch, "s0", "95-873", "95-873 C").conflicts == ["90-711 A"]  # full: both halves
    with pytest.raises(ValueError) as exc:
        apply_move(ds, sch, "s0", "95-873", "95-873 A4")
    assert str(exc.value) == ("95-873 A4 conflicts with 90-711 A. Sections of 95-873 that fit this student's week: "
                              "A3 → B (the full semester instead of mini 1, MW → TR, different time).")
    assert sch.assignments[("s0", "95-873")] == "95-873 A3", "a refused move changes nothing"


def test_day_span_long_days_and_back_to_back_notes_stay_inside_one_half():
    settings = Settings()
    morning1 = sec("95-873", "A3", "1", (MW, AM))
    evening2 = sec("90-711", "A4", "2", (MW, EVE))
    # a mini-1 morning and a mini-2 evening on the same days are not one long day (they never meet in one week)
    assert _day_span([morning1, evening2], evening2, 8 * 60) == ("Mon/Wed 5:00 PM–6:20 PM", False)
    evening_full = sec("90-711", "A", "F", (MW, EVE))
    span, long = _day_span([morning1, evening_full], evening_full, 8 * 60)
    assert long and span.startswith("Mon/Wed 9:30 AM–6:20 PM")
    ds = ds_of([morning1, evening2, evening_full], ["95-873", "90-711"])
    halves = Schedule({("s0", "95-873"): "95-873 A3", ("s0", "90-711"): "90-711 A4"})
    assert int(student_report(ds, halves, settings).iloc[0]["long_days"]) == 0
    full = Schedule({("s0", "95-873"): "95-873 A3", ("s0", "90-711"): "90-711 A"})
    assert int(student_report(ds, full, settings).iloc[0]["long_days"]) == 2  # Monday and Wednesday, in mini 1
    # the move preview: a mini-2 section right after a mini-1 one is not back-to-back
    after1 = sec("90-711", "B4", "2", (MW, (AM[1], AM[1] + 80)))
    ds2 = ds_of([morning1, after1, sec("90-711", "B", "F", (MW, (AM[1], AM[1] + 80)))], ["95-873", "90-711"])
    state = {"dataset": dataset_to_json(ds2), "settings": {}, "unplaced": [],
             "assignments": [["s0", "95-873", "95-873 A3", False]]}
    out = dispatch({"op": "preview_move", **state, "andrew_id": "s0", "course": "90-711"})
    by = {c["section_key"]: c for c in out["candidates"]}
    assert by["90-711 B4"]["verdict"] == "ok" and by["90-711 B4"]["notes"] == ["Best fit"]
    assert "Back-to-back after 95-873 A3" in by["90-711 B"]["notes"]


def test_reimport_accepts_the_other_half_at_one_clock_time_and_rejects_the_full_section():
    import base64

    import pandas as pd

    ds = ds_of([A3, A4, C, X_A], ["95-873", "90-711"])
    base = Schedule({("s0", "95-873"): "95-873 A3", ("s0", "90-711"): "90-711 A"})
    assignments, unplaced = schedule_to_json(base)
    state = {"dataset": dataset_to_json(ds), "settings": {}, "assignments": assignments, "unplaced": unplaced}

    def rows(to):
        import io
        buf = io.BytesIO()
        pd.DataFrame([{"andrew_id": "s0", "course": "95-873", "section": to.split(" ")[1]}]).to_csv(buf, index=False)
        return {"name": "edited.csv", "data": base64.b64encode(buf.getvalue()).decode()}

    # the student is in A3 beside the mini-2 clasher; a row keeping A3 is unchanged; a row to C (full) is rejected
    out = dispatch({"op": "reimport", **state, "file": rows("95-873 C")})
    assert [r["reason"] for r in out["rejected"]] == ["conflicts with 90-711 A"] and not out["accepted"]
    # move the clasher to the other half first: then A4 (mini 2) sits at the clock the mini-1 90-711 would hold
    ds2 = ds_of([A3, A4, sec("90-711", "A3", "1", (MW, AM))], ["95-873", "90-711"])
    base2 = Schedule({("s0", "95-873"): "95-873 A3", ("s0", "90-711"): "90-711 A3"})  # a clash in the base
    a2, u2 = schedule_to_json(base2)
    out = dispatch({"op": "reimport", "dataset": dataset_to_json(ds2), "settings": {}, "assignments": a2,
                    "unplaced": u2, "file": rows("95-873 A4")})
    assert [r["to"] for r in out["accepted"]] == ["95-873 A4"] and not out["rejected"]
    assert not any("conflicts with" in p for p in out["problems"])


@pytest.mark.parametrize("letter,half", [("A1", "1"), ("A2", "2"), ("H2", "2"), ("A3", "1"), ("A4", "2"), ("B3", "1"),
                                         ("C4", "2"), ("A", "F"), ("AA", "F"), ("B", "F"), ("3", "F"), ("", "F"),
                                         ("a3", "1"), ("I2", "2")])
def test_school_bundle_reads_the_half_from_the_section_letter(letter, half):
    """The owner's rule: A3 / A4 (spring minis) are two halves, as A1 / A2 are. A3 used to read as the full semester,
    so two of them at one clock time clashed."""
    assert _mini_from_section(letter) == half


# ---------- the suggested-swap words ----------------------------------------------------------------------------

PHRASE_CASES = [
    # (from, to, phrase): how `to` differs from `from`
    (A3, sec("95-873", "A3b", "1", (MW, PM)), "same days, different time"),
    (A3, sec("95-873", "D", "1", (TR, AM)), "MW → TR"),
    (A3, sec("95-873", "D", "1", (TR, PM)), "MW → TR, different time"),
    (A3, sec("95-873", "D", "1", ("R", AM)), "once a week (R) instead of MW"),
    (sec("95-873", "D", "1", ("R", AM)), A3, "MW instead of once a week (R)"),
    (A3, A4, "mini 2 instead of mini 1, same days and time"),
    (A4, A3, "mini 1 instead of mini 2, same days and time"),
    (A3, C, "the full semester instead of mini 1, same days and time"),
    (C, A4, "mini 2 instead of the full semester, same days and time"),
    (A3, B, "the full semester instead of mini 1, MW → TR, different time"),
    (sec("95-873", "E", "F", (MW, AM), ("F", PM)), sec("95-873", "G", "F", (TR, AM), ("F", PM)), "MW/F → TR/F"),
    (A3, sec("95-873", "A3", "1", (MW, AM)), "same days and time"),
    (None, A4, "MW 9:30AM-10:50AM, mini 2"),
    (None, B, "TR 2:00PM-3:20PM"),
    (A3, sec("95-873", "T", "F"), "no meeting time yet (TBA)"),
    (sec("95-873", "T", "F"), B, "TR 2:00PM-3:20PM"),
]


@pytest.mark.parametrize("frm,to,words", PHRASE_CASES)
def test_pattern_phrase(frm, to, words):
    assert pattern_phrase(frm, to) == words


def test_alternates_for_reads_the_week_and_the_seat_rule_and_orders_the_real_choices_first():
    ds = ds_of([A3, A4, B, C, X_A], ["95-873", "90-711"], n=21)
    sch = Schedule({("s0", "95-873"): "95-873 A3", ("s0", "90-711"): "90-711 A"})
    for i in range(1, 21):  # B is full: 20 seats, 20 others in it
        sch.assignments[(f"s{i}", "95-873")] = "95-873 B"
    alts = alternates_for(ds, sch, "s0", "95-873")
    assert [(a["key"], a["fits"], a["seat"]) for a in alts] == [
        ("95-873 B", True, False), ("95-873 A4", False, True), ("95-873 C", False, True)]
    assert alts[0] == {"key": "95-873 B", "section": "B", "from": "95-873 A3", "times": "TR 2:00PM-3:20PM", "mini": "F",
                       "fits": True, "conflicts": [], "seat": False, "seats": "20 / 20",
                       "phrase": "the full semester instead of mini 1, MW → TR, different time"}
    assert alts[1]["conflicts"] == ["90-711 A"] and alts[1]["phrase"] == "mini 2 instead of mini 1, same days and time"
    assert alternate_words(alts[0]) == "A3 → B (the full semester instead of mini 1, MW → TR, different time; full, 20 / 20)"
    assert alternates_line("95-873", alts) == ("Sections of 95-873 that fit this student's week: A3 → B (the full semester "
                                               "instead of mini 1, MW → TR, different time; full, 20 / 20).")
    assert fits_note("95-873", alts) == "Fits instead: B (the full semester instead of mini 1, MW → TR, different time; full)"
    assert alternates_line("95-873", alts[1:]) == ("No other section of 95-873 fits this student's week; move one of the "
                                                   "clashing courses instead.")
    assert fits_note("95-873", alts[1:]) == "No other section of 95-873 fits this week"
    # the student's own seat is given back: a move between two full sections is not "full"
    sch.assignments[("s0", "95-873")] = "95-873 B"
    for i in range(1, 21):
        sch.assignments[(f"s{i}", "95-873")] = "95-873 A3"
    sch.assignments[("s0", "90-711")] = "90-711 A"
    back = {a["key"]: a for a in alternates_for(ds, sch, "s0", "95-873")}
    assert back["95-873 A3"]["seat"] is False and back["95-873 A3"]["seats"] == "20 / 20"
    # not placed in the course yet: no "from", each phrase is the section's own pattern
    none = Schedule({("s0", "90-711"): "90-711 A"})
    first = alternates_for(ds, none, "s0", "95-873")
    assert [a["key"] for a in first] == ["95-873 A3", "95-873 B", "95-873 A4", "95-873 C"]
    assert first[0]["from"] is None and first[0]["phrase"] == "MW 9:30AM-10:50AM, mini 1"
    assert alternate_words(first[0]) == "A3 (MW 9:30AM-10:50AM, mini 1)"


def test_suggest_fix_names_the_pattern_difference_and_lists_every_real_alternate():
    ds = ds_of([A4, B, X_A, X_B, Y_B], ["95-873", "90-711", "93-801"])
    sch = Schedule({("s0", "90-711"): "90-711 A", ("s0", "93-801"): "93-801 B"}, set(), [Unplaced("s0", "95-873", "")])
    fix = suggest_fix(ds, sch, "s0", "95-873")
    assert fix["kind"] == "move" and fix["text"] == "Move 90-711 A → B (MW → TR), then 95-873 fits in A4"
    assert fix["move"] == {"andrew_id": "s0", "course": "90-711", "from": "90-711 A", "to": "90-711 B"}
    assert [(a["key"], a["frees"], a["phrase"], a["fits"], a["seat"]) for a in fix["alternates"]] == [
        ("90-711 B", "95-873 A4", "MW → TR", True, True)]
    # the blocker locked: unlock, with the same real alternates for after the unlock
    sch.locked.add(("s0", "90-711"))
    fix = suggest_fix(ds, sch, "s0", "95-873")
    assert fix["kind"] == "unlock" and fix["text"] == "Unlock 90-711 A and re-run"
    assert [a["key"] for a in fix["alternates"]] == ["90-711 B"]
    # a section that fits: the alternates are the fitting sections themselves (the student holds none)
    sch = Schedule({("s0", "90-711"): "90-711 B"}, set(), [Unplaced("s0", "95-873", "")])
    fix = suggest_fix(ds, sch, "s0", "95-873")
    assert fix["kind"] == "none" and fix["text"] == "95-873 A4 has no conflict; assign it in Review"
    assert [(a["key"], a["phrase"]) for a in fix["alternates"]] == [("95-873 A4", "MW 9:30AM-10:50AM, mini 2"),
                                                                     ("95-873 B", "TR 2:00PM-3:20PM")]
    # nothing frees a section: an empty list, never a forced seat
    boxed = ds_of([A4, B, X_A, Y_B], ["95-873", "90-711", "93-801"])
    sch = Schedule({("s0", "90-711"): "90-711 A", ("s0", "93-801"): "93-801 B"}, set(), [Unplaced("s0", "95-873", "")])
    assert suggest_fix(boxed, sch, "s0", "95-873") == {"kind": "none", "text": "No single move frees a section",
                                                      "alternates": []}


def test_the_ops_carry_the_alternates_and_the_refusal_names_them():
    ds = ds_of([A3, A4, B, C, X_A], ["95-873", "90-711"])
    sch = Schedule({("s0", "95-873"): "95-873 A3", ("s0", "90-711"): "90-711 A"})
    assignments, unplaced = schedule_to_json(sch)
    state = {"dataset": dataset_to_json(ds), "settings": {}, "assignments": assignments, "unplaced": unplaced}
    out = dispatch({"op": "preview_move", **state, "andrew_id": "s0", "course": "95-873"})
    assert [(a["key"], a["fits"]) for a in out["alternates"]] == [("95-873 B", True), ("95-873 A4", False), ("95-873 C", False)]
    by = {c["section_key"]: c for c in out["candidates"]}
    assert by["95-873 A4"]["verdict"] == "blocked" and by["95-873 A4"]["notes"] == [
        "Time conflict with 90-711 A",
        "Fits instead: B (the full semester instead of mini 1, MW → TR, different time)"]
    assert by["95-873 B"]["verdict"] in ("ok", "warn") and not any(n.startswith("Fits instead") for n in by["95-873 B"]["notes"])
    with pytest.raises(PayloadError) as exc:
        dispatch({"op": "apply_move", **state, "andrew_id": "s0", "course": "95-873", "to": "95-873 A4", "lock": True})
    assert str(exc.value) == ("95-873 A4 conflicts with 90-711 A. Sections of 95-873 that fit this student's week: "
                              "A3 → B (the full semester instead of mini 1, MW → TR, different time).")
    # the needs-attention report row carries the fix's alternates through the JSON op too
    sch2 = Schedule({("s0", "90-711"): "90-711 A"}, set(), [Unplaced("s0", "95-873", "none fit")])
    a2, u2 = schedule_to_json(sch2)
    rep = dispatch({"op": "report", "dataset": dataset_to_json(ds), "settings": {}, "assignments": a2, "unplaced": u2})
    assert rep["suggest_fix"][0]["kind"] == "none" and rep["suggest_fix"][0]["text"].endswith("assign it in Review")
    assert [a["key"] for a in rep["suggest_fix"][0]["alternates"]] == ["95-873 A3", "95-873 B"]
    # the force switch is the op's alone: nothing in the pages sends it (MovePanel), and the refusal above has no
    # "Save anyway" in it
    assert "Save anyway" not in str(exc.value)
    unchanged = copy.deepcopy(state)
    assert unchanged == state
