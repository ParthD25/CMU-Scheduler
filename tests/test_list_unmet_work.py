"""Round 8 (review, 2026-11-23): the build's last step (engine._list_unmet) reads each student's rows only, so its work
grows with the term, not with the term squared. Round 7's second pass read every row of the build twice for each
requirement left with no course: 4,500 students and 17,960 rows took 22.65 s, past the build's time limit
(limits.ENGINE_BUDGET_S), where 0.08 s had done. The test counts the rows the step reads, so it does not hang on the
speed of the machine. Synthetic ids only.
"""
from scheduler import engine
from scheduler.engine import run
from scheduler.models import Dataset, PlacementGroup, Program, Schedule, Student
from tests.conftest import sec

COURSES = [f"90-7{i:02d}" for i in range(8)]  # four cells of two courses each
ELECTIVE = "95-800"


class _Counted(list):
    """A list of rows that counts each row read from it, by index or by a loop over it."""

    def __init__(self, rows):
        super().__init__(rows)
        self.reads = 0

    def __getitem__(self, i):
        self.reads += 1 if isinstance(i, int) else len(range(*i.indices(len(self))))
        return super().__getitem__(i)

    def __iter__(self):
        for row in super().__iter__():
            self.reads += 1
            yield row


def _term(n: int) -> tuple[Dataset, Schedule]:
    """`n` students of one program with four cells (90-700; 90-701) ... (90-706; 90-707), nothing decided, and one
    section a course, already full, so no request finds a seat and each cell is listed by a row of its own course.
    Every fourth student holds 90-701 B and the elective 95-800 A, both locked, at one time on Monday: the build
    releases 90-701 B (its course has another section), asks for 90-701 on its own, and lists it."""
    sections = [sec(c, "A", "MTWR"[i % 4], 480 + 90 * (i // 4), 560 + 90 * (i // 4), capacity=1, enrolled=1)
                for i, c in enumerate(COURSES)]
    sections += [sec(ELECTIVE, "A", "M", 660, 740), sec(COURSES[1], "B", "M", 660, 740)]
    ds = Dataset(sections={s.key: s for s in sections},
                 students={f"s{k:05d}": Student(f"s{k:05d}", "P") for k in range(n)},
                 programs={"P": Program("P", list(COURSES))}, exemptions={},
                 placement_groups=[PlacementGroup(f"g{i}", (COURSES[2 * i], COURSES[2 * i + 1])) for i in range(4)])
    base = Schedule()
    for k in range(0, n, 4):
        aid = f"s{k:05d}"
        base.assignments[(aid, COURSES[1])] = f"{COURSES[1]} B"
        base.assignments[(aid, ELECTIVE)] = f"{ELECTIVE} A"
        base.locked |= {(aid, COURSES[1]), (aid, ELECTIVE)}
    return ds, base


def _reads(n: int, monkeypatch) -> tuple[int, Schedule]:
    """The rows the last step read on _term(n), and the build."""
    real = engine._list_unmet
    seen = []

    def counted(st, ds, in_scope):
        st.schedule.unplaced = rows = _Counted(st.schedule.unplaced)
        try:
            real(st, ds, in_scope)
        finally:
            seen.append(rows.reads)
            st.schedule.unplaced = list(st.schedule.unplaced)

    monkeypatch.setattr(engine, "_list_unmet", counted)
    ds, base = _term(n)
    sch = run(ds, base=base)
    monkeypatch.setattr(engine, "_list_unmet", real)
    assert len(seen) == 1
    return seen[0], sch


def test_the_last_step_reads_each_students_rows_only(monkeypatch):
    small, built = _reads(200, monkeypatch)
    big, built2 = _reads(400, monkeypatch)
    for sch, n in ((built, 200), (built2, 400)):
        # nothing has a seat: the only placements are the kept elective rows, and 90-701 B went back to the scheduler
        assert sch.assignments == {(f"s{k:05d}", ELECTIVE): f"{ELECTIVE} A" for k in range(0, n, 4)}
        assert sch.released_locks == {(f"s{k:05d}", COURSES[1]) for k in range(0, n, 4)}
        # and every requirement is listed by a row under one of its courses
        rows = {(u.andrew_id, u.course) for u in sch.unplaced}
        assert all(any((f"s{k:05d}", c) in rows for c in COURSES[2 * i:2 * i + 2]) for k in range(n) for i in range(4))
    # twice the students, about twice the reads: round 7's step read about four times as many (each requirement read
    # every row of the build twice)
    assert big <= 2.2 * small, (small, big)
    # and a few reads a row: each requirement reads its own student's rows
    assert small <= 40 * len(built.unplaced), (small, len(built.unplaced))
