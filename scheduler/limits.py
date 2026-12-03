"""Workload bounds shared by hosted JSON, file imports and the offline engine."""
from collections import Counter

from .models import Dataset

MAX_ITEMS = 50_000
MAX_PROGRAMS = 100
MAX_CORE_COURSES = 100
MAX_MEETINGS = 20
MAX_DEMAND = 100_000
# Spreadsheet limits (.xlsx and CSV): a small .xlsx can unzip to gigabytes or name a cell in column XFD on every row;
# a 3 MB CSV can hold 1.5 million one-character rows or header columns. xlsx.check_workbook enforces them before any
# sheet is opened (src/lib/xlsx.ts holds the browser's copies: MAX_ENTRY_BYTES, MAX_ENTRIES).
MAX_UNZIPPED_BYTES, MAX_XLSX_COLUMNS, MAX_XLSX_ROWS = 30_000_000, 200, 50_000
MAX_XLSX_PARTS = 200  # src/lib/xlsx.ts MAX_ENTRIES
# Round 2 audit (F), 2026-10-31: the readers build every tab dense, from A1 to its last row and column (python-calamine
# before any slice, openpyxl's full load one MergedCell per merged cell), and a workbook may list one part under many tab
# names. So the cells of every tab entry a read follows are added up, merged ranges and <dimension> included, and the
# total is refused past this many before a reader opens the file. It admits a 50,000 x 22 Students tab plus the other
# tabs; the synthetic 200-student school workbooks need under 5,000. Default chosen, office to confirm.
MAX_XLSX_CELLS = 2_000_000
MAX_XLSX_SHEETS = 200  # tab entries in xl/workbook.xml (a real workbook has a few dozen)
# Round 2 review, 2026-10-31: merged ranges across every tab entry a read follows. openpyxl's full load makes an object
# for each range (and _merged_values walks each), so 1,000 overlapping A1:GR2000 ranges in a 1.6 KB file took minutes;
# their areas add up against MAX_XLSX_CELLS and their count against this. A curriculum map has a few hundred. Default
# chosen, office to confirm.
MAX_XLSX_MERGES = 20_000
# The process bound is the platform's: vercel.json gives api/engine.py maxDuration 60 s and memory 2048 MB (Vercel's
# default size, set explicitly 2026-10-31 so it is not changed by a platform default). MAX_XLSX_CELLS keeps the largest workbook a reader may build to a small
# part of that (about 2,000,000 x 32 bytes in Rust plus the Python cells, a few hundred MB at worst), so the bound is
# enforced before the reader starts rather than by the platform killing the instance.
# Round 10 (L1): seconds a build may take from the start of the schedule op (webapi.op_schedule, Streamlit). The engine
# then answers the best valid schedule so far (engine.run's deadline), leaving 15 s of the platform's 60 (vercel.json
# maxDuration) for the sign-in check, parsing, the reports and the answer; tests/test_engine_deadline.py pins it.
ENGINE_BUDGET_S = 40


def check_workload(ds: Dataset) -> None:
    """Check the demand upper bound without constructing student-course pairs."""
    for label, items, limit in (("students", ds.students, MAX_ITEMS), ("sections", ds.sections, MAX_ITEMS),
                                ("programs", ds.programs, MAX_PROGRAMS), ("exemptions", ds.exemptions, MAX_ITEMS)):
        if len(items) > limit:
            raise ValueError(f"dataset exceeds {limit} {label}")
    if any(len(p.core_courses) > MAX_CORE_COURSES for p in ds.programs.values()):
        raise ValueError(f"program exceeds {MAX_CORE_COURSES} core courses")
    if any(len(s.meetings) > MAX_MEETINGS for s in ds.sections.values()):
        raise ValueError(f"section exceeds {MAX_MEETINGS} meetings")
    if any(len(cs) > MAX_CORE_COURSES for cs in ds.exemptions.values()):
        raise ValueError(f"student exceeds {MAX_CORE_COURSES} exemptions")
    counts = Counter(s.program for s in ds.students.values())
    demand = sum(counts[name] * len(p.core_courses) for name, p in ds.programs.items())
    if demand > MAX_DEMAND:
        raise ValueError(f"dataset exceeds {MAX_DEMAND} student-course requests; split it into smaller terms")
