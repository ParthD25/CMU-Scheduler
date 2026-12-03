"""Round 8.2 (F10): every school master download that is not the real FINAL carries a red last tab named like
"TEST DATA · DRAFT" that the workbook opens on (src/lib/xlsx.ts setNoticeSheet, src/lib/school-master.ts). The office
may upload such a copy again as its Master sheet, so the engine must convert it exactly as it converts the same
workbook without the tab: its A1 (the description) is no Andrew ID header and its name no courses, Students or
exemptions tab.

``with_mark_tab`` writes the package the way setNoticeSheet does (a new last worksheet part with a rich inline title,
its content type and relationship, the <sheet> entry, every workbook view opening on it, tabSelected taken off the
other tabs); school-master.test.mjs runs the real download through the engine too. Synthetic data only."""
from __future__ import annotations

import base64
import io
import re
import zipfile

import openpyxl
import pandas as pd

from scheduler.school_bundle import load_school_bundle
from scheduler.school_synth import write_school_workbooks
from scheduler.webapi import dispatch

TAB = "TEST DATA · DRAFT"
TITLE = "TEST DATA · DRAFT · Run #1 v1"
LINES = [
    "This is a draft, not the final school master.",
    "It holds test data, not the real class.",
    "The Students tab has this run's sections. The scheduler adds this tab to every copy that is not the real final "
    "master and leaves it off that one.",
]
MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
WORKSHEET = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"


def with_mark_tab(data: bytes) -> bytes:
    """``data`` with the mark tab added last and opened first, as setNoticeSheet writes it."""
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        parts = {n: z.read(n) for n in z.namelist()}
    n = 1
    while f"xl/worksheets/sheet{n}.xml" in parts:
        n += 1
    part = f"xl/worksheets/sheet{n}.xml"
    row = lambda r, text: f'<row r="{r}"><c r="A{r}" t="inlineStr"><is><t>{text}</t></is></c></row>'  # noqa: E731
    parts[part] = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        f'<worksheet xmlns="{MAIN}"><sheetPr><tabColor rgb="FFC00000"/></sheetPr>'
        f'<dimension ref="A1:A{len(LINES) + 1}"/><sheetViews><sheetView tabSelected="1" workbookViewId="0"/></sheetViews>'
        '<cols><col min="1" max="1" width="100" customWidth="1"/></cols><sheetData>'
        '<row r="1" ht="27" customHeight="1"><c r="A1" t="inlineStr"><is><r><rPr><b/><sz val="20"/>'
        f'<color rgb="FFC00000"/></rPr><t>{TITLE}</t></r></is></c></row>'
        + "".join(row(i + 2, line) for i, line in enumerate(LINES))
        + "</sheetData></worksheet>"
    ).encode()
    override = (f'<Override PartName="/{part}" '
                'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>')
    parts["[Content_Types].xml"] = parts["[Content_Types].xml"].decode().replace("</Types>", override + "</Types>").encode()
    rels = parts["xl/_rels/workbook.xml.rels"].decode()
    rid = max(int(i) for i in re.findall(r'Id="rId(\d+)"', rels)) + 1
    rel = f'<Relationship Id="rId{rid}" Type="{WORKSHEET}" Target="worksheets/sheet{n}.xml"/>'
    parts["xl/_rels/workbook.xml.rels"] = rels.replace("</Relationships>", rel + "</Relationships>").encode()
    wb = parts["xl/workbook.xml"].decode()
    tabs = len(re.findall(r"<sheet\b", wb))
    sheet_id = max(int(i) for i in re.findall(r'sheetId="(\d+)"', wb)) + 1
    wb = wb.replace("</sheets>", f'<sheet name="{TAB}" sheetId="{sheet_id}" r:id="rId{rid}"/></sheets>')
    assert re.search(r'<workbookView\b[^>]*activeTab="\d+"', wb)
    parts["xl/workbook.xml"] = re.sub(r'activeTab="\d+"', f'activeTab="{tabs}"', wb).encode()
    for name in [p for p in parts if p.startswith("xl/worksheets/sheet") and p != part]:
        parts[name] = re.sub(rb'\s+tabSelected="(?:1|true)"', b"", parts[name])
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for name, b in parts.items():
            z.writestr(name, b)
    return out.getvalue()


def _named(data: bytes, name: str) -> io.BytesIO:
    buf = io.BytesIO(data)
    buf.name = name
    return buf


def test_the_mark_tab_is_last_open_and_the_only_selected_tab(tmp_path):
    master = write_school_workbooks(tmp_path, n_students=6)["master_sheet"].read_bytes()
    wb = openpyxl.load_workbook(io.BytesIO(with_mark_tab(master)))
    assert wb.sheetnames[-1] == TAB and wb.active.title == TAB
    assert [ws.title for ws in wb.worksheets if ws.sheet_view.tabSelected] == [TAB]
    assert [wb[TAB].cell(r, 1).value for r in range(1, len(LINES) + 2)] == [TITLE, *LINES]


def test_a_master_with_the_mark_tab_converts_exactly_as_one_without(tmp_path):
    master = write_school_workbooks(tmp_path, n_students=12)["master_sheet"].read_bytes()
    plain = load_school_bundle(master_sheet=_named(master, "Master sheet.xlsx"))
    marked = load_school_bundle(master_sheet=_named(with_mark_tab(master), "Master sheet.xlsx"))
    assert len(plain.students) > 0 and plain.report.ok
    for frame in ("students", "sections", "exemptions"):
        pd.testing.assert_frame_equal(getattr(marked, frame), getattr(plain, frame), obj=frame)
    assert marked.placements == plain.placements
    assert marked.report.warnings == plain.report.warnings
    assert marked.report.errors == plain.report.errors
    assert marked.warning_groups == plain.warning_groups
    assert marked.tabs_found["master_sheet"] == [*plain.tabs_found["master_sheet"], TAB]
    assert marked.hidden_tabs == plain.hidden_tabs == {}
    assert not any(TAB in w or TITLE in w for w in marked.report.warnings + marked.report.errors)


def test_op_school_bundle_answers_the_same_for_a_marked_master(tmp_path):
    files = write_school_workbooks(tmp_path, n_students=8)

    def convert(master: bytes) -> dict:
        payload = {key: {"name": path.name, "data": base64.b64encode(path.read_bytes()).decode()}
                   for key, path in files.items() if key != "master_sheet"}
        payload["master_sheet"] = {"name": files["master_sheet"].name, "data": base64.b64encode(master).decode()}
        return dispatch({"op": "school_bundle", "files": payload})

    master = files["master_sheet"].read_bytes()
    plain, marked = convert(master), convert(with_mark_tab(master))
    assert plain["ok"], plain["errors"]
    assert marked["tabs_found"].pop("master_sheet") == [*plain["tabs_found"].pop("master_sheet"), TAB]
    assert marked == plain
