"""Fake copies of Erin’s four school workbooks — generated at test / demo time.

Layouts match the Oct 2026 Drive format reference (tab names, headers, merged
curriculum blocks, combined ``NNNNN S`` course keys, NBSP capacities). Andrew IDs
are ``test001``… and names are ``Test Student 001``. Nothing here is school data.
Callers write to a temp folder — these files are never committed.
"""
from __future__ import annotations

from datetime import time
from io import BytesIO
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from .program_aliases import ALIASES  # noqa: F401 — table lives in program_aliases.py


EXEMPTION_TABS = (
    "90819 exemptions",
    "90812 exemptions",
    "95888 exemptions",
    "95703 exemptions",
    "95710 exemptions",
    "95796 exemptions",
    "90713 exemptions",
    "90777 exemptions",
    "90711 exemptions",
    "90710 exemptions",
)

CONFLICT_TABS = (
    "HCAIT", "MS,MS3,MS-DC", "DA", "MEIM", "MAM", "MISM", "BIDA", "ARMY", "AIM", "MSISPM", "MPM",
)


def fake_student(i: int) -> dict[str, str]:
    n = i + 1
    return {
        "andrew_id": f"test{n:03d}",
        "last": "Student",
        "first": f"Test {n:03d}",
        "full_name": f"Test Student {n:03d}",
    }


def _save(wb: Workbook) -> bytes:
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def conflict_sheets_bytes() -> bytes:
    """11 program tabs, Course No dashed, col A = ``90819 OR`` or a note, review columns, 0-unit seminars."""
    wb = Workbook()
    header = ["", "Course No", "Section", "Course Title", "Units", "Day", "Begin Time", "End Time",
              "Review Day", "Review Begin Time", "Review End Time"]
    # rows: (col_a, course, section, title, units, day, begin, end, rday, rbegin, rend)
    by_tab: dict[str, list] = {
        "HCAIT": [
            ["", "95-877", "A", "Strategic Communications", 12, "TR", "09:30AM", "10:50AM", "", "", ""],
            ["", "95-703", "A", "Database Management", 12, "MW", "11:00AM", "12:20PM", "F", "09:00AM", "10:20AM"],
            ["", "95-703", "B", "Database Management", 12, "TR", "12:30PM", "01:50PM", "", "", ""],
            ["90819 OR", "90-819", "A", "Python for DA", 12, "MW", "03:30PM", "04:50PM", "", "", ""],
            ["95888 OR", "95-888", "A1", "Digital Financial Planning", 6, "TR", "03:30PM", "04:50PM", "", "", ""],
            ["", "90-836", "A", "Health Systems", 12, "TR", "02:00PM", "03:20PM", "", "", ""],
            ["", "95-740", "A", "HCA Seminar", 0, "F", "12:00PM", "01:00PM", "", "", ""],
        ],
        "MS,MS3,MS-DC": [
            ["", "90-707", "A", "Statistical Methods", 12, "MW", "09:30AM", "10:50AM", "", "", ""],
            ["", "90-711", "B", "Statistical Reasoning", 12, "TR", "11:00AM", "12:20PM", "", "", ""],
            ["", "90-777", "A", "Intermediate Stats", 12, "F", "09:00AM", "11:50AM", "", "", ""],
            ["", "90-710", "A", "Applied Economics", 12, "MW", "02:00PM", "03:20PM", "", "", ""],
            ["", "90-709", "A", "Intermediate Economics", 12, "TR", "02:00PM", "03:20PM", "", "", ""],
            ["", "94-700", "A1", "ODI", 6, "TR", "09:30AM", "10:50AM", "", "", ""],
            ["", "94-700", "B1", "ODI", 6, "MW", "03:30PM", "04:50PM", "", "", ""],
            ["", "94-700", "H2", "ODI", 6, "TR", "03:30PM", "04:50PM", "", "", ""],
            ["", "90-713", "A", "Policy & Politics", 12, "MW", "12:30PM", "01:50PM", "", "", ""],
            ["", "90-714", "A", "Policy & Politics", 12, "TR", "12:30PM", "01:50PM", "", "", ""],
            ["", "90-727", "A", "PPM Seminar", 0, "F", "12:00PM", "12:50PM", "", "", ""],
            # note row — no course
            ["", "", "", "try not to register for 94700 B1 or H2 if they are registered for 90707A or 90711 B", "", "", "", "", "", "", ""],
        ],
        "DA": [
            ["", "90-800", "A", "Data Viz Python", 12, "MW", "09:30AM", "10:50AM", "", "", ""],
            ["", "90-777", "A", "Intermediate Stats", 12, "F", "09:00AM", "11:50AM", "", "", ""],
            ["90819 OR", "90-819", "A", "Python for DA", 12, "MW", "03:30PM", "04:50PM", "", "", ""],
            ["95888 OR", "95-888", "A1", "DFP", 6, "TR", "03:30PM", "04:50PM", "", "", ""],
            ["", "90-713", "A", "Policy & Politics", 12, "MW", "12:30PM", "01:50PM", "", "", ""],
            ["", "90-714", "A", "Policy & Politics", 12, "TR", "12:30PM", "01:50PM", "", "", ""],
        ],
        "MEIM": [
            ["", "93-861", "A", "Script & Story Analysis", 12, "TBA", "TBA", "TBA", "", "", ""],
            ["see below", "93-861", "F26", "Script dates", 0, "F", "09:00AM", "12:00PM", "", "", ""],
            ["", "94-700", "A1", "ODI", 6, "TR", "09:30AM", "10:50AM", "", "", ""],
            ["", "90-741", "A", "EIM Prof Seminar", 0, "F", "01:00PM", "01:50PM", "", "", ""],
            ["", "", "", "try not to register for 94700 B1 or H2 if they are registered for 90707A or 90711 B", "", "", "", "", "", "", ""],
        ],
        "MAM": [
            ["", "93-703", "A", "Arts Enterprises", 12, "MW", "11:00AM", "12:20PM", "", "", ""],
            ["", "93-877", "A", "Strategic Communications", 12, "TR", "09:30AM", "10:50AM", "", "", ""],
            ["", "93-847", "A", "Arts Mgmt Prof Seminar", 0, "F", "12:00PM", "12:50PM", "", "", ""],
        ],
        "MISM": [
            ["", "95-703", "A", "Database Management", 12, "MW", "11:00AM", "12:20PM", "F", "09:00AM", "10:20AM"],
            ["", "95-703", "B", "Database Management", 12, "TR", "12:30PM", "01:50PM", "", "", ""],
            ["", "95-896", "A", "Python", 12, "MW", "09:30AM", "10:50AM", "", "", ""],
            ["", "95-796", "A", "Statistics", 12, "TR", "02:00PM", "03:20PM", "", "", ""],
            ["", "95-710", "A", "Economics", 12, "MW", "02:00PM", "03:20PM", "", "", ""],
        ],
        "BIDA": [
            ["", "95-891", "A", "Introduction to AI", 12, "MW", "09:30AM", "10:50AM", "", "", ""],
            ["", "95-891", "B", "Introduction to AI", 12, "TR", "02:00PM", "03:20PM", "", "", ""],
            ["", "95-703", "A", "Database Management", 12, "MW", "11:00AM", "12:20PM", "F", "09:00AM", "10:20AM"],
            ["", "94-700", "A1", "ODI", 6, "TR", "09:30AM", "10:50AM", "", "", ""],
            ["", "94-834", "A", "Econometrics I", 12, "MW", "03:30PM", "04:50PM", "", "", ""],
            ["", "95-796", "A", "Statistics", 12, "TR", "02:00PM", "03:20PM", "", "", ""],
            ["", "95-866", "A", "Applied BA", 12, "MW", "12:30PM", "01:50PM", "", "", ""],
            ["", "95-819", "A", "A/B Testing", 12, "TR", "12:30PM", "01:50PM", "", "", ""],
            ["", "95-871", "A", "BIDA Seminar", 0, "F", "12:00PM", "12:50PM", "", "", ""],
        ],
        "ARMY": [
            ["already registered for this", "10-601", "A", "Intro to ML", 12, "MW", "03:30PM", "04:50PM", "", "", ""],
            ["", "95-815", "A", "Data Engineering", 12, "TR", "09:30AM", "10:50AM", "", "", ""],
        ],
        "AIM": [
            ["use A & B 1st", "95-891", "C", "Introduction to AI", 12, "F", "09:00AM", "11:50AM", "", "", ""],
            ["", "95-891", "A", "Introduction to AI", 12, "MW", "09:30AM", "10:50AM", "", "", ""],
            ["", "95-888", "A1", "DFP", 6, "TR", "03:30PM", "04:50PM", "", "", ""],
            ["", "94-804", "A1", "AI Strategy", 6, "MW", "02:00PM", "03:20PM", "F", time(9, 30), time(10, 50)],
            ["", "94-879", "A2", "Operationalizing AI", 6, "MW", "02:00PM", "03:20PM", "", "", ""],
            ["", "95-886", "A", "AIM Seminar", 0, "F", "01:00PM", "01:50PM", "", "", ""],
        ],
        "MSISPM": [
            ["", "95-752", "A", "Intro to Info Sec Mgmt", 12, "MW", "11:00AM", "12:20PM", "", "", ""],
            ["90812 OR", "90-812", "A", "Python 1", 12, "TR", "11:00AM", "12:20PM", "", "", ""],
            ["95888 OR", "95-888", "A1", "DFP", 6, "TR", "03:30PM", "04:50PM", "", "", ""],
            ["", "95-843", "A", "MSISPM Seminar", 0, "F", "12:00PM", "12:50PM", "", "", ""],
        ],
        "MPM": [
            ["", "91-801", "A", "Statistics", 12, "M", "06:00PM", "08:50PM", "", "", ""],
        ],
    }
    first = True
    for tab in CONFLICT_TABS:
        ws = wb.active if first else wb.create_sheet(tab)
        if first:
            ws.title = tab
            first = False
        ws.append(header)
        for row in by_tab.get(tab, []):
            ws.append(row)
    # ARMY stray note in col M (index 13)
    army = wb["ARMY"]
    army.cell(2, 13).value = "I originally had 3:30"
    return _save(wb)


def curriculum_map_bytes() -> bytes:
    """One tab, merged column-A program blocks, OR cells with semicolons, 0-unit seminar rows without numbers."""
    wb = Workbook()
    ws = wb.active
    ws.title = "Sheet1"
    ws["A1"] = "*This curriculum map applies to students starting at Heinz in F26."
    ws["B2"] = "Fall 1"
    ws["B2"].font = Font(bold=True)

    blocks = [
        ("MSPPM (MS, MS3, MSDC 1st year)", [
            "Economics (90-710; 90-709)",
            "Statistics (90-707; 90-711; 90-777)",
            "Elective 1",
            "ODI (94-700)",
            "Policy & Politics (90-713; 90-714)",
        ]),
        ("MS-DA", [
            "Economics (90-710; 90-709)",
            "Policy & Politics (90-713; 90-714)",
            "Python 2 or DFP (90-819; 95-888)",
            "Data Viz Python (90-800)",
            "Statistics (90-777)",
            "Elective 1",
        ]),
        ("HCA", [
            "Strategic Communications (95-877)",
            "Database (95-703)",
            "Python 2 or DFP (90-819; 95-888)",
            "Data Viz Python (90-800)",
            "Statistics (90-777)",
            "Health Systems (90-836)",
        ]),
        ("MISM", [
            "Python (95-896)",
            "Database (95-703)",
            "Statistics (95-796)",
            "Economics (95-710)",
            "Elective 1",
        ]),
        ("BIDA", [
            "Python (95-896)",
            "Database (95-703)",
            "ODI (94-700)",
            "Econometrics I (94-834)",
            "Statistics (95-796)",
            "ABA or A/B Testing (95-866; 95-819)",
            "Elective 1",
        ]),
        ("ARMY", [
            "Python (95-896)",
            "Intro to ML (10-601)",
            "Statistics (95-796)",
            "Data Engineering (95-815)",
            "Economics (95-710)",
            "HC/SCS Selective",
        ]),
        ("AIM", [
            "Intro to AI (95-891)",
            "DFP (95-888)",
            "Decision Modeling (95-762)",
            "Statistics (95-796)",
            "Data Engineering (95-815)",
            "AI Strategy (94-804)",
            "Operationalizing AI (94-879)",
        ]),
        ("AIM-16", [
            "Intro to AI (95-891)",
            "DFP (95-888)",
            "Decision Modeling (95-762)",
            "Statistics (95-796)",
            "Data Engineering (95-815)",
            "AI Strategy (94-804)",
            "Operationalizing AI (94-879)",
        ]),
        ("MSISPM", [
            "Intro to Info Sec Mgmt (95-752)",
            "Statistics (90-707; 90-711; 90-777)",
            "Python 1 or DFP (90-812; 95-888)",
            "Economics (95-710)",
            "Elective 1",
        ]),
        ("MAM", [
            "Economics (90-710; 90-709)",
            "Statistics (90-707; 90-711; 90-777)",
            "Arts Mgmt Prof Seminar (0 units)",
            "Arts Enterprises (93-703)",
            "Strategic Communications (93-877)",
        ]),
        ("MEIM", [
            "Economics (90-710; 90-709)",
            "Statistics (90-707; 90-711; 90-777)",
            "EIM Prof Seminar (0 units)",
            "Script & Story Analysis (93-861)",
            "Elective 1",
            "ODI (94-700)",
        ]),
        ("MPM", [
            "91-801 Statistics",
        ]),
    ]
    row = 3
    for label, reqs in blocks:
        start = row
        for i, req in enumerate(reqs):
            ws.cell(row, 1, label if i == 0 else None)
            ws.cell(row, 2, req)
            row += 1
        if row - 1 > start:
            ws.merge_cells(start_row=start, start_column=1, end_row=row - 1, end_column=1)
            ws.cell(start, 1).alignment = Alignment(vertical="center", wrap_text=True)
    return _save(wb)


def room_capacity_bytes() -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Sheet1"
    ws.append(["OLD\nNumber", "Room Number", "Capacity"])
    rooms = [
        ("NEW", "HBH 1002", 63),
        ("NEW", "HBH 1004", 30),
        ("NEW", "HBH 1005", 48),
        ("NEW", "HBH 1006", 38),
        ("NEW", "HBH 1007", 35),
        ("NEW", "HBH 1202", 50),
        ("NEW", "HBH 1204", 60),
        ("NEW", "HBH 1206", 60),
        ("NEW", "HBH 1208", 24),
        ("NEW", "HBH A301", 150),
        ("EXEC ED", "HBH 9999", "\xa042"),
    ]
    for old, room, cap in rooms:
        ws.append([old, room, cap])
    return _save(wb)


def _courses_headers() -> list:
    return [
        "Course",
        "Units (Course)",
        "Long Title",
        "New enrollment",
        "Actual Enrollment",
        "Maximum Enrollment",
        "over/under",
        "room\nCapacity",
        "enrolled",
        "",
        "Day",
        "Begin Time",
        "End Time",
        "Building Id",
        "Room Number",
        "Delivery Mode",
    ]


def master_sheet_bytes(*, n_students: int = 12) -> bytes:
    """``courses`` (lowercase) + Students + 10 exemption tabs. Fake names only."""
    wb = Workbook()
    yellow = PatternFill("solid", fgColor="FFFF00")

    courses = wb.active
    courses.title = "courses"
    courses.append(_courses_headers())
    for col in (4, 7, 8, 9, 10):
        courses.cell(1, col).fill = yellow

    # Combined keys, -1 units, padded TBA, mixed room types, two meetings, typed vs sheet disagreement.
    offerings = [
        # course, units, title, actual, max, typed_h, day, begin, end, bldg, room
        ("95891 A", 12, "Introduction to AI", 3, 40, 63, "MW", "09:30AM", "10:50AM", "HBH", 1002),
        ("95891 B", 12, "Introduction to AI", 4, 40, 30, "TR", "02:00PM", "03:20PM", "HBH", 1004),
        ("95891 C", 12, "Introduction to AI", 4, 40, 48, "F", "09:00AM", "11:50AM", "HBH", 1005),
        ("95703 A", 12, "Database Management", 8, 50, 63, "MW", "11:00AM", "12:20PM", "HBH", 1002.0),
        ("95703 A", 12, "Database Management", 8, 50, 63, "F", "09:00AM", "10:20AM", "HBH", 1002.0),
        ("95703 B", 12, "Database Management", 6, 50, 60, "TR", "12:30PM", "01:50PM", "HBH", 1206),
        ("94700 A1", 6, "ODI", 3, 35, 24, "TR", "09:30AM", "10:50AM", "HBH", 1208),
        ("94700 B1", 6, "ODI", 5, 35, 48, "MW", "03:30PM", "04:50PM", "HBH", 1005),
        ("94700 H2", 6, "ODI", 4, 35, 48, "TR", "03:30PM", "04:50PM", "HBH", 1005),
        ("90713 A", 12, "Policy & Politics", 2, 50, 50, "MW", "12:30PM", "01:50PM", "HBH", 1202),
        ("90714 A", 12, "Policy & Politics", 1, 60, 60, "TR", "12:30PM", "01:50PM", "HBH", 1204),
        ("90711 B", 12, "Statistical Reasoning", 2, 40, 30, "TR", "11:00AM", "12:20PM", "HBH", 1004),
        ("90707 A", 12, "Statistical Methods", 2, 40, 63, "MW", "09:30AM", "10:50AM", "HBH", 1002),
        ("90819 A", 12, "Python for DA", 1, 40, 38, "MW", "03:30PM", "04:50PM", "HBH", 1006),
        ("95888 A1", 6, "DFP", 1, 40, 35, "TR", "03:30PM", "04:50PM", "HBH", 1007),
        ("95871 A", 0, "BIDA Seminar", 0, 200, 150, "F", "12:00PM", "12:50PM", "HBH", "A301"),
        ("93847 A", 0, "Arts Mgmt Prof Seminar", 0, 40, 30, "F", "12:00PM", "12:50PM", "HBH", 1004),
        ("90741 A", 0, "EIM Prof Seminar", 0, 40, 30, "F", "01:00PM", "01:50PM", "HBH", 1004),
        ("90898 A", -1, "Variable unit", 0, 10, 8, "M", "09:00AM", "10:20AM", "HBH", 1107 if False else 1004),
        ("93861 A", 12, "Script & Story", 0, 20, 0, "TBA", "TBA    ", "TBA    ", "TBA", "TBA"),
        ("95762 A", 12, "Decision Modeling", 1, 40, 63, "MW", "12:30PM", "01:50PM", "HBH", 1002),
        ("10601 A", 12, "Intro to ML", 2, 30, 0, "MW", "03:30PM", "04:50PM", "WEH", 5201),
    ]
    for off in offerings:
        course, units, title, actual, mx, typed, day, begin, end, bldg, room = off
        courses.append([
            course, units, title, 0, actual, mx, mx - actual, typed, actual, "under" if actual <= (typed or mx) else "over",
            day, begin, end, bldg, room, "IPE",
        ])
    # Typed disagreement: HBH 1006 is 34 here, room sheet says 38.
    for r in courses.iter_rows(min_row=2):
        if r[0].value == "90819 A":
            r[7].value = 34

    students = wb.create_sheet("Students")
    # Multi-line headers, numeric 95762, dashed 10-601, 0-units seminar on line 2.
    headers = [
        "Andrew ID", "Last", "First", "Degree Program Track Code",
        "94700\nODI", "90710\nEcon", "90709\nInt Econ", "90711\nStats w/R", "90707\nStats", "90777\nInter\nStats",
        "95703\nDB", "95891\nIntro to AI", "95888\nDFP", "90819", "90812",
        "0 units\n93847\nSeminar", "0 units\n95871\nSeminar", "10-601\nML", 95762.0,
        "94834", "95796", "91801\nStats",
    ]
    students.append(headers)
    tracks = ["MISMBI", "MISM16", "MSAISM16", "MS", "MS-DA", "MSISPM", "MSHCAIT", "MEIM", "MAM", "MSAISM", "MPM  PT", "MISMBI - ARMY"]
    for i in range(n_students):
        person = fake_student(i)
        track = tracks[i % len(tracks)]
        # course cells: EXEMPT or NNNNN S (no dash). A section letter only for a course the student's program lists
        # (MSPPM, BIDA and MEIM list ODI; AIM and AIM-16 list Intro to AI), so a build that keeps the Master sheet's
        # letters stays balanced and clash-free; every student has at least one letter.
        odi = "94700 A1" if track in ("MS", "MS3", "MS-DC", "MISMBI", "MEIM") else ""
        econ = "90710 A" if track in ("MS", "MS3", "MS-DC", "MS-DA", "MAM", "MEIM") and i % 3 == 0 else ""
        iecon = ""
        stats_r = "90711 B" if track in ("MS",) and i % 2 == 0 else ""
        stats = "90707 A" if track in ("MS",) and i % 2 == 1 else ""
        inter = "EXEMPT" if track == "MS" and i % 5 == 0 else ""
        db = ("EXEMPT" if track in ("MISM16", "MISMBI") and i % 4 == 0
              else "95703 A" if track in ("MISM16", "MISMBI") else "95703 B" if track == "MSHCAIT" else "")
        ai = "95891 A" if track in ("MSAISM16", "MSAISM") else ""
        dfp = "95888 A1" if track in ("MS-DA", "MSHCAIT", "MSAISM16") and i % 2 == 0 else ""
        py_da = "90819 A" if track in ("MS-DA", "MSHCAIT") and i % 2 == 1 else ""
        py_is = "90812 A" if track == "MSISPM" else ""
        mam_sem = "93847 A" if track == "MAM" else ""
        bida_sem = "95871 A" if track == "MISMBI" else ""
        ml = "10601 A" if track == "MISMBI - ARMY" else ""
        dec = "95762 A" if track in ("MSAISM16", "MSAISM") else ""
        ecm = "94834 A" if track == "MISMBI" else ""
        st796 = "95796 A" if track in ("MISM16", "MISMBI", "MSAISM16") else ""
        mpm_stats = "91801 A" if track.startswith("MPM") else ""
        students.append([
            person["andrew_id"], person["last"], person["first"], track,
            odi, econ, iecon, stats_r, stats, inter, db, ai, dfp, py_da, py_is,
            mam_sem, bida_sem, ml, dec, ecm, st796, mpm_stats,
        ])

    exempt_header = ["Andrew ID", "Last", "First", "Degree Program Track Code", "exempt/placement"]
    for name in EXEMPTION_TABS:
        ws = wb.create_sheet(name)
        ws.append(exempt_header)
    # One filled example so the assumed format is exercised (still fake).
    filled = wb["90711 exemptions"]
    demo = fake_student(0)
    filled.append([demo["andrew_id"], demo["last"], demo["first"], "MS", "exempt"])
    filled.append([fake_student(2)["andrew_id"], "Student", "Test 003", "MS", "90711"])
    return _save(wb)


def write_school_workbooks(folder: str | Path, *, n_students: int = 12) -> dict[str, Path]:
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    files = {
        "conflict_sheets": folder / "Conflict Sheets.xlsx",
        "curriculum_map": folder / "Curriculum map.xlsx",
        "room_capacity": folder / "Room capacity.xlsx",
        "master_sheet": folder / "Master sheet.xlsx",
    }
    files["conflict_sheets"].write_bytes(conflict_sheets_bytes())
    files["curriculum_map"].write_bytes(curriculum_map_bytes())
    files["room_capacity"].write_bytes(room_capacity_bytes())
    files["master_sheet"].write_bytes(master_sheet_bytes(n_students=n_students))
    return files


def workbooks_as_bytes(*, n_students: int = 12) -> dict[str, bytes]:
    return {
        "conflict_sheets": conflict_sheets_bytes(),
        "curriculum_map": curriculum_map_bytes(),
        "room_capacity": room_capacity_bytes(),
        "master_sheet": master_sheet_bytes(n_students=n_students),
    }
