#!/usr/bin/env python
"""openpyxl reads for scripts/verify/export_audit.mjs. Run with `.venv/bin/python -I`.

    python -I scripts/verify/export_audit_check.py <spec.json>

The spec names the downloaded files and carries the run's data (assignments, unplaced, dataset sections, ...).
Prints ONE JSON object of counts to stdout. Never prints a cell value that could be a name or an ID.
"""
from __future__ import annotations

import json
import re
import sys
import zipfile
from io import BytesIO

import openpyxl


# ---------- school master (mirrors src/lib/school-master.ts) ----------
def norm_head(h: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9]+", " ", str(h).strip().lower())).strip()


def students_layout(header: list[str]) -> dict:
    def find(*names):
        for i, h in enumerate(header):
            if norm_head(h) in names:
                return i
        return -1

    idc = find("andrew id", "andrewid", "andrew")
    track = find("degree program track code", "track code", "track", "program")
    last = find("last", "last name", "surname")
    first = find("first", "first name", "given name")
    name = find("student name", "full name", "legal name")
    if name < 0:
        name = next((i for i, h in enumerate(header) if norm_head(h) == "name"), -1)
    if idc < 0 or track < 0 or ((last < 0 or first < 0) and name < 0):
        raise SystemExit("master: Students headers not recognised")
    return {"id": idc, "track": track, "last": None if last < 0 else last, "first": None if first < 0 else first,
            "name": None if name < 0 else name}


def cell_text(v) -> str:
    if v is None:
        return ""
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v)


def students_table(path: str) -> tuple[list[str], list[tuple[int, list[str]]]]:
    wb = openpyxl.load_workbook(path, data_only=False)
    ws = wb["Students"]
    rows = []
    header: list[str] = []
    for r, row in enumerate(ws.iter_rows(values_only=True), 1):
        cells = [cell_text(c) for c in row]
        if r == 1:
            header = cells
        else:
            rows.append((r, cells))
    return header, rows


def same_section(a: str, b: str) -> bool:
    return re.sub(r"\s+", " ", a).strip().upper() == re.sub(r"\s+", " ", b).strip().upper()


def count_formulas(path: str) -> int:
    n = 0
    with zipfile.ZipFile(path) as z:
        for name in z.namelist():
            if name.startswith("xl/worksheets/") and name.endswith(".xml"):
                n += len(re.findall(r"<f[ >]", z.read(name).decode("utf8", "replace")))
    return n


def check_master(spec: dict) -> dict:
    up_header, up_rows = students_table(spec["uploadedMaster"])
    ex_header, ex_rows = students_table(spec["exportedMaster"])
    lay = students_layout(up_header)
    identity = {lay[k] for k in ("id", "track", "last", "first", "name") if lay[k] is not None}
    columns: dict[int, str] = {}
    for i, h in enumerate(up_header):
        if i in identity:
            continue
        m = re.search(r"(?:^|\D)(\d{2})-?(\d{3})(?=\D|$)", h.strip())
        if m:
            columns[i] = f"{m.group(1)}-{m.group(2)}"
    prefixes: dict[int, str] = {}
    for col, course in columns.items():
        sample = next((c[col].strip() for _, c in up_rows if col < len(c) and c[col].strip() and c[col].strip().upper() != "EXEMPT"), None)
        full = re.match(r"^(\d{2}-?\d{3})\s+", sample) if sample else None
        prefixes[col] = f"{full.group(1)} " if full else ("" if sample else f"{course.replace('-', '')} ")
    schedule = {(a[0], a[1]): a[2] for a in spec["assignments"]}
    with_rows = {a[0] for a in spec["assignments"]} | {u[0] for u in spec.get("unplaced", [])}
    run_programs = spec.get("runPrograms") or []
    student_programs = {k.strip().lower(): v for k, v in (spec.get("studentPrograms") or {}).items()}
    ex_by_row = {r: c for r, c in ex_rows}
    # round 8.1 highlight: cells the run fills, changes or clears carry a solid FFF2CC fill; nothing else does
    wb_styled = openpyxl.load_workbook(spec["exportedMaster"])
    ws_styled = wb_styled["Students"]

    def yellow(r: int, col: int) -> bool:
        f = ws_styled.cell(row=r, column=col + 1).fill
        rgb = str(getattr(getattr(f, "fgColor", None), "rgb", "") or "").upper()
        return getattr(f, "fill_type", None) == "solid" and rgb.endswith("FFF2CC")

    hl = {"expected": 0, "found": 0, "missing": 0, "extra": 0, "new": 0, "changed": 0, "cleared": 0}

    def mark(r: int, col: int, kind: str | None) -> None:
        on = yellow(r, col)
        hl["found"] += on
        if kind:
            hl["expected"] += 1
            hl[kind] += 1
            hl["missing"] += not on
        else:
            hl["extra"] += on

    out = {"studentRows": 0, "inRunRows": 0, "courseColumns": len(columns), "cellsChecked": 0, "matched": 0,
           "cleared": 0, "overwritten": 0, "exempt": 0, "uncovered": 0, "blankKept": 0,
           "mismatch": {"section": 0, "cleared": 0, "exempt": 0, "uncovered": 0, "blank": 0, "rowShift": 0}}
    for r, cells in up_rows:
        if not any(c.strip() for c in cells):
            continue
        out["studentRows"] += 1
        ex_cells = ex_by_row.get(r, [])
        get = lambda cs, i: cs[i].strip() if i < len(cs) else ""  # noqa: E731
        sid = get(cells, lay["id"]).lower()
        if get(ex_cells, lay["id"]).lower() != sid:
            out["mismatch"]["rowShift"] += 1
            continue
        program = get(cells, lay["track"])
        from_ds = student_programs.get(sid)
        covered = (not run_programs) or ((from_ds or program) in run_programs)
        in_run = sid in with_rows or (from_ds is not None and covered)
        if in_run:
            out["inRunRows"] += 1
        for col, course in columns.items():
            prev, new = get(cells, col), get(ex_cells, col)
            out["cellsChecked"] += 1
            section = schedule.get((sid, course))
            if prev.upper() == "EXEMPT":
                out["exempt"] += 1
                if new != prev:
                    out["mismatch"]["exempt"] += 1
                mark(r, col, None)
                continue
            if section:
                expected = prefixes[col] + section[len(course) + 1:]
                out["matched"] += 1
                if not same_section(new, expected):
                    out["mismatch"]["section"] += 1
                if prev and not same_section(prev, expected):
                    out["overwritten"] += 1
                mark(r, col, None if prev and same_section(prev, expected) else ("changed" if prev else "new"))
            elif prev:
                if in_run:
                    out["cleared"] += 1
                    if new != "":
                        out["mismatch"]["cleared"] += 1
                    mark(r, col, "cleared")
                else:
                    out["uncovered"] += 1
                    if new != prev:
                        out["mismatch"]["uncovered"] += 1
                    mark(r, col, None)
            else:
                out["blankKept"] += 1
                if new != "":
                    out["mismatch"]["blank"] += 1
                mark(r, col, None)
    with zipfile.ZipFile(spec["exportedMaster"]) as z:
        wb_xml = z.read("xl/workbook.xml").decode("utf8", "replace")
        calc = re.search(r"<calcPr\b[^>]*>", wb_xml)
        out["calcPr"] = calc.group(0) if calc else ""
        out["fullCalcOnLoad"] = bool(re.search(r'<calcPr\b[^>]*\bfullCalcOnLoad="1"', wb_xml))
        core = z.read("docProps/core.xml").decode("utf8", "replace") if "docProps/core.xml" in z.namelist() else ""
        desc = re.search(r"<dc:description>(.*?)</dc:description>", core, re.S)
        out["description"] = desc.group(1) if desc else ""
    out["highlight"] = hl
    with zipfile.ZipFile(spec["exportedMaster"]) as z:
        styles = z.read("xl/styles.xml").decode("utf8", "replace") if "xl/styles.xml" in z.namelist() else ""
    out["highlight"]["stylesFill"] = bool(re.search(r'rgb="FFFFF2CC"', styles, re.I))
    # round 8.2 (F10): a master that is not the real FINAL opens on a red last tab whose A1 is the description. The tab
    # names and that A1 are the app's and the office's words, never a student's name or ID.
    last = wb_styled.worksheets[-1]
    color = last.sheet_properties.tabColor
    out["markTab"] = {"sheets": wb_styled.sheetnames, "last": last.title, "active": wb_styled.active.title,
                      "a1": cell_text(last["A1"].value) if last.title != "Students" else "",
                      "tabColor": str(color.rgb) if color is not None and color.rgb is not None else None,
                      "selected": [ws.title for ws in wb_styled.worksheets if ws.sheet_view.tabSelected]}
    out["formulasUploaded"] = count_formulas(spec["uploadedMaster"])
    out["formulasExported"] = count_formulas(spec["exportedMaster"])
    if spec.get("filedMaster"):
        f_header, f_rows = students_table(spec["filedMaster"])
        flay = students_layout(f_header)
        name_cols = [flay[k] for k in ("last", "first", "name") if flay[k] is not None]
        up_names = 0
        filed_names = 0
        filed_rows = 0
        ids_equal = 0
        up_ids = {}
        for r, cells in up_rows:
            if any(c.strip() for c in cells):
                up_ids[r] = cells[lay["id"]].strip().lower() if lay["id"] < len(cells) else ""
                up_names += sum(1 for c in name_cols if c < len(cells) and cells[c].strip())
        for r, cells in f_rows:
            if not any(c.strip() for c in cells):
                continue
            filed_rows += 1
            filed_names += sum(1 for c in name_cols if c < len(cells) and cells[c].strip())
            if (cells[flay["id"]].strip().lower() if flay["id"] < len(cells) else "") == up_ids.get(r):
                ids_equal += 1
        out["filed"] = {"rows": filed_rows, "nameCellsUploaded": up_names, "nameCellsFiled": filed_names,
                        "idsEqualToUploaded": ids_equal, "formulas": count_formulas(spec["filedMaster"])}
        with zipfile.ZipFile(spec["filedMaster"]) as z:
            core = z.read("docProps/core.xml").decode("utf8", "replace") if "docProps/core.xml" in z.namelist() else ""
            desc = re.search(r"<dc:description>(.*?)</dc:description>", core, re.S)
            out["filed"]["description"] = desc.group(1) if desc else ""
    return out


# ---------- engine workbooks ----------
def check_rosters(path: str) -> dict:
    wb = openpyxl.load_workbook(path, read_only=True)
    total = 0
    sheets = 0
    for name in wb.sheetnames:
        if name in ("Cover", "Index"):
            continue
        rows = [r for r in wb[name].iter_rows(min_row=2, values_only=True) if r and r[0] is not None]
        total += len(rows)
        sheets += 1
    index_sum = None
    if "Index" in wb.sheetnames:
        rows = list(wb["Index"].iter_rows(values_only=True))
        head = [str(c).strip().lower() if c is not None else "" for c in rows[0]] if rows else []
        if "students" in head:
            i = head.index("students")
            index_sum = sum(int(r[i]) for r in rows[1:] if r and r[i] is not None)
    cover = [str(r[0]) for r in wb["Cover"].iter_rows(values_only=True) if r and r[0] is not None] if "Cover" in wb.sheetnames else []
    return {"sheets": wb.sheetnames[:3], "sectionSheets": sheets, "rosterRows": total, "indexStudents": index_sum, "cover": cover}


def check_assignments(path: str) -> dict:
    wb = openpyxl.load_workbook(path, read_only=True)
    ws = wb["Assignments"]
    rows = [r for r in ws.iter_rows(values_only=True) if any(c is not None for c in r)]
    head = [str(c).strip().lower() if c is not None else "" for c in rows[0]]
    li = head.index("locked")
    locked = sum(1 for r in rows[1:] if str(r[li]).strip().lower() == "true")
    cover = [str(r[0]) for r in wb["Cover"].iter_rows(values_only=True) if r and r[0] is not None] if "Cover" in wb.sheetnames else []
    return {"rows": len(rows) - 1, "locked": locked, "columns": head, "cover": cover}


def over_max_rows(ws) -> list[str]:
    rows = [r for r in ws.iter_rows(values_only=True) if any(c is not None for c in r)]
    if not rows:
        return []
    head = [str(c).strip() for c in rows[0]]
    ci, si = head.index("Course"), head.index("Section")
    return [f"{rows[i][ci]} {rows[i][si]}" for i in range(1, len(rows)) if rows[i][ci] is not None]


def check_capacity(path: str) -> dict:
    wb = openpyxl.load_workbook(path, read_only=True)
    ws = wb["Section capacity"]
    rows = [r for r in ws.iter_rows(values_only=True) if any(c is not None for c in r)]
    head = [str(c).strip() for c in rows[0]]
    ci, si, st = head.index("Course"), head.index("Section"), head.index("Status")
    over = sorted(f"{r[ci]} {r[si]}" for r in rows[1:] if r[st] == "OVER MAX")
    return {"rows": len(rows) - 1, "overMax": over}


def below_target(wb) -> dict:
    """Round 9: the advisor workbook's below-target students three ways: the Cover line's N, the rows whose "Below
    target" cell says "Below by", and the rows filled light red (F8C9C9)."""
    cover = 0
    if "Cover" in wb.sheetnames:
        for r in wb["Cover"].iter_rows(values_only=True):
            m = re.match(r"(\d+) student\(s\) below the unit target", str(r[0] or ""))
            if m:
                cover = int(m.group(1))
    flagged = filled = 0
    if "Units & flags" in wb.sheetnames:
        rows = list(wb["Units & flags"].iter_rows())
        head = [str(c.value or "").strip() for c in rows[0]] if rows else []
        if "Below target" in head:
            i = head.index("Below target")
            flagged = sum(1 for r in rows[1:] if str(r[i].value or "").startswith("Below by"))
            filled = sum(1 for r in rows[1:] if str(r[0].fill.fgColor.rgb or "").upper().endswith("F8C9C9"))
    return {"cover": cover, "flagged": flagged, "filled": filled}


def check_zip(path: str) -> dict:
    out = {"names": [], "overMaxUnion": [], "advisorBooks": 0, "perBook": {}, "below": {}}
    with zipfile.ZipFile(path) as z:
        out["names"] = z.namelist()
        union: set[str] = set()
        for name in z.namelist():
            if not re.search(r"advisor_.*\.xlsx$", name):
                continue
            out["advisorBooks"] += 1
            wb = openpyxl.load_workbook(BytesIO(z.read(name)))
            rows = over_max_rows(wb["Over max"]) if "Over max" in wb.sheetnames else []
            out["perBook"][name] = len(rows)
            out["below"][name] = below_target(wb)
            union |= set(rows)
        out["overMaxUnion"] = sorted(union)
    return out


# ---------- round 9: rosters for professors ----------
ROSTER_HEAD = ["Andrew ID", "Name", "CMU email", "Program", "Meetings", "Room", "Mini / units"]


def roster_book(wb, key: str | None = None, assignments: list | None = None) -> dict:
    sheets = wb.sheetnames
    rows = [r for r in wb["Roster"].iter_rows(values_only=True)] if "Roster" in sheets else []
    head = [str(c) if c is not None else "" for c in rows[0]] if rows else []
    body = [r for r in rows[1:] if r and r[0] is not None]
    ids = sorted(str(r[0]) for r in body)
    emails_ok = sum(1 for r in body if r[2] == f"{r[0]}@andrew.cmu.edu")
    blank = sum(1 for r in body if not r[2])
    cover = [str(r[0]) for r in wb["Cover"].iter_rows(values_only=True) if r and r[0] is not None] if "Cover" in sheets else []
    sec = list(wb["Section"].iter_rows(values_only=True)) if "Section" in sheets else []
    students = sec[1][-1] if len(sec) > 1 else None
    out = {"sheets": sheets, "columns": head == ROSTER_HEAD, "rows": len(body), "emailsOk": emails_ok, "blankEmails": blank,
           "cover": cover, "sectionStudents": students}
    if key is not None and assignments is not None:
        out["idsMatch"] = ids == sorted(a[0] for a in assignments if a[2] == key)
    return out


def check_section_roster(path: str, key: str | None, assignments: list) -> dict:
    return roster_book(openpyxl.load_workbook(path), key, assignments)


def check_rosters_zip(path: str) -> dict:
    out = {"names": [], "rows": 0, "stamped": 0}
    with zipfile.ZipFile(path) as z:
        out["names"] = sorted(z.namelist())
        for name in z.namelist():
            book = roster_book(openpyxl.load_workbook(BytesIO(z.read(name))))
            out["rows"] += book["rows"]
            out["stamped"] += 1 if any(("TEST DATA" in c or "SYNTHETIC DEMO DATA" in c) for c in book["cover"]) else 0
    return out


def fmt_time(minutes: int) -> str:
    h, m = divmod(int(minutes), 60)
    suffix = "AM" if h < 12 else "PM"
    return f"{(h % 12) or 12}:{m:02d}{suffix}"


def check_conflict(path: str, sections: list[dict]) -> dict:
    wb = openpyxl.load_workbook(path, read_only=True)
    cover = " ".join(str(r[0]) for r in wb["Cover"].iter_rows(values_only=True) if r and r[0] is not None) if "Cover" in wb.sheetnames else ""
    by_key = {(s["course"], s["section"]): s.get("meetings") or [] for s in sections}
    out = {"sheets": len(wb.sheetnames) - 1, "rows": 0, "unknownSections": 0, "mismatch": {"day": 0, "review": 0, "also": 0},
           "withReview": 0, "withAlso": 0, "regenerated": "Regenerated by the scheduler" in cover, "cover": cover[:200]}
    want = ["Course No", "Section", "Day", "Begin Time", "End Time", "Review Day", "Review Begin Time", "Review End Time", "Also meets"]
    for name in wb.sheetnames:
        if name == "Cover":
            continue
        rows = list(wb[name].iter_rows(values_only=True))
        if not rows:
            continue
        head = [str(c).strip() if c is not None else "" for c in rows[0]]
        try:
            ix = {w: head.index(w) for w in want}
        except ValueError:
            out["unknownSections"] += len(rows) - 1
            continue
        t = lambda r, w: cell_text(r[ix[w]]).strip() if ix[w] < len(r) else ""  # noqa: E731
        for r in rows[1:]:
            if not any(c is not None for c in r):
                continue
            out["rows"] += 1
            key = (t(r, "Course No"), t(r, "Section"))
            if key not in by_key:
                out["unknownSections"] += 1
                continue
            # the main meeting: the most class time per week, then more days, then the file's order (stable sort)
            meetings = sorted(by_key[key], key=lambda m: (-(len(m["days"]) * (m["end"] - m["start"])), -len(m["days"])))
            primary = meetings[0] if meetings else None
            review = meetings[1] if len(meetings) > 1 else None
            exp_day = (primary["days"], fmt_time(primary["start"]), fmt_time(primary["end"])) if primary else ("", "", "")
            exp_rev = (review["days"], fmt_time(review["start"]), fmt_time(review["end"])) if review else ("", "", "")
            exp_also = "; ".join(f"{m['days']} {fmt_time(m['start'])}-{fmt_time(m['end'])}" for m in meetings[2:])
            if review:
                out["withReview"] += 1
            if len(meetings) > 2:
                out["withAlso"] += 1
            if (t(r, "Day"), t(r, "Begin Time"), t(r, "End Time")) != exp_day:
                out["mismatch"]["day"] += 1
            if (t(r, "Review Day"), t(r, "Review Begin Time"), t(r, "Review End Time")) != exp_rev:
                out["mismatch"]["review"] += 1
            if t(r, "Also meets") != exp_also:
                out["mismatch"]["also"] += 1
    return out


def main() -> None:
    spec = json.load(open(sys.argv[1], encoding="utf8"))
    out: dict = {}
    if spec.get("uploadedMaster") and spec.get("exportedMaster"):
        out["master"] = check_master(spec)
    if spec.get("rosters"):
        out["rosters"] = check_rosters(spec["rosters"])
    if spec.get("assignmentsBook"):
        out["assignments"] = check_assignments(spec["assignmentsBook"])
    if spec.get("capacity"):
        out["capacity"] = check_capacity(spec["capacity"])
    for i, zp in enumerate(spec.get("zips") or []):
        out[f"zip{i}"] = check_zip(zp)
    if spec.get("conflict"):
        out["conflict"] = check_conflict(spec["conflict"], spec.get("sections") or [])
    if spec.get("sectionRoster"):
        out["sectionRoster"] = check_section_roster(spec["sectionRoster"], spec.get("sectionRosterKey"), spec.get("assignments") or [])
    if spec.get("sectionRostersZip"):
        out["sectionRostersZip"] = check_rosters_zip(spec["sectionRostersZip"])
    if spec.get("filedRoster"):
        out["filedRoster"] = check_section_roster(spec["filedRoster"], spec.get("sectionRosterKey"), spec.get("assignments") or [])
    json.dump(out, sys.stdout)


if __name__ == "__main__":
    main()
