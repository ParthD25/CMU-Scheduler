"""An oversized .xlsx is refused from its zip directory and cell coordinates before any reader opens a sheet
(xlsx.check_workbook): python-calamine would otherwise allocate a dense range out to the far cell."""
from __future__ import annotations

import io
import zipfile

import pytest
from openpyxl import Workbook

from scheduler import ingest, limits, xlsx
from scheduler.school_bundle import load_school_bundle


def _workbook(cells: dict[str, str], name: str = "upload.xlsx") -> io.BytesIO:
    wb = Workbook()
    for ref, value in cells.items():
        wb.active[ref] = value
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    buf.name = name
    return buf


def _far_column() -> io.BytesIO:
    return _workbook({"A1": "x", "ZZ20000": "y"})


_CT = ('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
       '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
       '<Default Extension="xml" ContentType="application/xml"/>'
       '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
       '<Override PartName="/{part}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>')
_RELS = ('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
         '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/{kind}" Target="{target}"/></Relationships>')
_WB = ('<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
       'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet" sheetId="1" r:id="rId1"/></sheets></workbook>')


def _raw_workbook(sheet_data: str, part: str = "xl/worksheets/sheet1.xml") -> io.BytesIO:
    """A workbook written by hand, not by openpyxl (which only ever emits '<c r="A1" ...>'): the sheet XML and the
    part's name are exactly what the test says, as a crafted upload's would be."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("[Content_Types].xml", _CT.format(part=part))
        z.writestr("_rels/.rels", _RELS.format(kind="officeDocument", target="xl/workbook.xml"))
        z.writestr("xl/workbook.xml", _WB)
        z.writestr("xl/_rels/workbook.xml.rels", _RELS.format(kind="worksheet", target="/" + part))
        z.writestr(part, '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
                         f"<sheetData>{sheet_data}</sheetData></worksheet>")
    buf.seek(0)
    buf.name = "upload.xlsx"
    return buf


# the shapes a hand-made sheet can take that openpyxl never writes; each one calamine lays out in full (hundreds of MB)
CRAFTED = {
    "positional cells, no r at all": ("<row>" + "<c><v>1</v></c>" * 702 + "</row>", "column ZZ"),
    "r after another attribute": ('<row r="1"><c s="0" r="ZZ20000"><v>1</v></c></row>', "column ZZ"),
    "an 8-digit cell row": ('<row r="1"><c r="A12345678"><v>1</v></c></row>', "row 12,345,678"),
    "an 8-digit row tag": ('<row r="12345678"><c><v>1</v></c></row>', "row 12,345,678"),
    "a 4-letter column": ('<row r="1"><c r="AAAA2"><v>1</v></c></row>', "column AAAA"),
    "single-quoted refs": ("<row r='1'><c r='ZZ20000'><v>1</v></c></row>", "column ZZ"),
    "a reference too long to convert": ('<row r="1"><c r="A' + "9" * 5000 + '"><v>1</v></c></row>', "row 100,000,000"),
    "rows without r, counted by place": ("<row><c><v>1</v></c></row>" * 50_002, "row 50,002"),
}


@pytest.mark.parametrize("shape", CRAFTED)
@pytest.mark.parametrize("part", ["xl/worksheets/sheet1.xml", "xl/ws/sheet1.xml", "xl/worksheets/sheet1.bin"])
def test_hand_made_sheet_xml_is_refused_whatever_its_shape_or_part_name(shape, part):
    sheet_data, where = CRAFTED[shape]
    with pytest.raises(xlsx.WorkbookTooLarge, match=f"reaches {where}"):
        xlsx.check_workbook(_raw_workbook(sheet_data, part))


# what a regex over the raw XML misses and the real reader (quick-xml) still parses (second review, round 11)
BYPASSES = {
    "a '>' inside an earlier attribute of the same tag": ('<row r="1"><c s="&gt;" t=">" r="ZZ20000"><v>1</v></c></row>', "column ZZ"),
    "namespace-prefixed tags": ('<x:row xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" r="1">'
                                '<x:c r="ZZ20000"><x:v>1</x:v></x:c></x:row>', "column ZZ"),
    "a prefixed r attribute": ('<x:row xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" x:r="60000">'
                               "<x:c><x:v>1</x:v></x:c></x:row>", "row 60,000"),
}


@pytest.mark.parametrize("shape", BYPASSES)
def test_what_a_regex_misses_is_still_refused(shape):
    sheet_data, where = BYPASSES[shape]
    with pytest.raises(xlsx.WorkbookTooLarge, match=f"reaches {where}"):
        xlsx.check_workbook(_raw_workbook(sheet_data))


def _raw_workbook_before_sheet_data(prefix: str, sheet_data: str) -> io.BytesIO:
    """_raw_workbook with ``prefix`` between the worksheet start tag and <sheetData>."""
    buf = _raw_workbook(sheet_data)
    out = io.BytesIO()
    with zipfile.ZipFile(buf) as src, zipfile.ZipFile(out, "w") as dst:
        for info in src.infolist():
            data = src.read(info)
            if info.filename == "xl/worksheets/sheet1.xml":
                data = data.replace(b"<sheetData>", prefix.encode() + b"<sheetData>", 1)
            dst.writestr(info, data)
    out.seek(0)
    out.name = "upload.xlsx"
    return out


_FAR = '<row r="1"><c r="A1"><v>1</v></c></row><row r="60000"><c r="A60000"><v>1</v></c></row>'
# an XML fault placed before the far cell: expat stops there, quick-xml (python-calamine 0.9.0) reads on and lays the sheet
# out in full (third review, round 11); the scan used to count only bytes from the fault on
FAULTS = {
    "a stray & before sheetData": _raw_workbook_before_sheet_data("<sheetPr><x>a & b</x></sheetPr>", _FAR),
    "an undefined entity before sheetData": _raw_workbook_before_sheet_data("<sheetPr><x>a&nbsp;b</x></sheetPr>", _FAR),
    "a doctype after the root tag": _raw_workbook_before_sheet_data("<!DOCTYPE x>", _FAR),
    "an & in an attribute the reader never reads": _raw_workbook(
        '<row r="1"><c r="A1" foo="&x"><v>1</v></c><c r="ZZ20000"><v>1</v></c></row>'),
    "a duplicate attribute on an earlier tag": _raw_workbook('<row r="1" s="1" s="2"><c r="A1"><v>1</v></c></row>' + _FAR),
    "a control character in a value": _raw_workbook('<row r="1"><c r="A1" t="str"><v>a\x01b</v></c></row>' + _FAR),
}


@pytest.mark.parametrize("shape", FAULTS)
def test_a_sheet_expat_rejects_is_refused_as_not_a_workbook(shape):
    buf = FAULTS[shape]
    with pytest.raises(zipfile.BadZipFile, match="not well-formed"):
        xlsx.check_workbook(buf)
    buf.seek(0)
    bundle = load_school_bundle(conflict_sheets=buf)  # the same plain error a non-zip gets; no new wording
    assert bundle.report.errors == ["Conflict Sheets: this file is not an Excel workbook (.xlsx). Save it as .xlsx and choose it again."]
    assert "conflict_sheets" not in bundle.tabs_found


def test_a_sheet_cut_off_mid_tag_is_refused_too():
    buf = _raw_workbook(_FAR)
    out = io.BytesIO()
    with zipfile.ZipFile(buf) as src, zipfile.ZipFile(out, "w") as dst:
        for info in src.infolist():
            data = src.read(info)
            dst.writestr(info, data[:-15] if info.filename == "xl/worksheets/sheet1.xml" else data)
    out.seek(0)
    with pytest.raises(zipfile.BadZipFile, match="not well-formed"):  # the final flush, not only the chunks
        xlsx.check_workbook(out)


def _understate(buf: io.BytesIO, part: str, claimed: int) -> io.BytesIO:
    """The zip with its central directory saying `part` inflates to `claimed` bytes (the local header and the CRC are
    left alone, as a crafted upload's would be: the real reader inflates the whole stream whatever the directory says)."""
    raw = bytearray(buf.getvalue())
    at = 0
    while (at := raw.find(b"PK\x01\x02", at)) >= 0:
        name_len = int.from_bytes(raw[at + 28:at + 30], "little")
        if raw[at + 46:at + 46 + name_len] == part.encode():
            raw[at + 24:at + 28] = claimed.to_bytes(4, "little")
            break
        at += 4
    else:
        raise AssertionError(part)
    out = io.BytesIO(bytes(raw))
    out.name = "upload.xlsx"
    return out


def test_decompressed_bytes_are_counted_as_read_not_as_the_directory_claims(monkeypatch):
    part = "xl/worksheets/sheet1.xml"
    big = _raw_workbook('<row r="1"><c r="A1"><v>' + "1" * 20_000 + "</v></c></row>", part)
    assert zipfile.ZipFile(big).getinfo(part).file_size > 20_000
    lying = _understate(big, part, 100)
    assert zipfile.ZipFile(lying).getinfo(part).file_size == 100, "the directory now understates the part"
    monkeypatch.setattr(limits, "MAX_UNZIPPED_BYTES", 10_000)  # above what the directory claims in all, below the truth
    with pytest.raises(xlsx.WorkbookTooLarge, match="when unzipped"):
        xlsx.check_workbook(lying)
    # and a far cell past the claimed size is still seen: the scan reads the real stream to its end
    monkeypatch.setattr(limits, "MAX_UNZIPPED_BYTES", 30_000_000)
    far = _understate(_raw_workbook('<row r="1"><c r="A1"><v>' + "1" * 20_000 + '</v></c><c r="ZZ20000"><v>1</v></c></row>', part), part, 100)
    with pytest.raises(xlsx.WorkbookTooLarge, match="reaches column ZZ"):
        xlsx.check_workbook(far)


def test_a_part_that_is_not_xml_only_costs_its_bytes():
    buf = _raw_workbook('<row r="1"><c r="A1"><v>1</v></c></row>')
    with zipfile.ZipFile(buf, "a") as z:
        z.writestr("xl/media/image1.png", b"\x89PNG not xml at all <c r=\"ZZ20000\">")
    buf.seek(0)
    xlsx.check_workbook(buf)  # a picture is not a sheet; whatever looks like a tag in it is not read


def test_hand_made_sheet_within_the_bounds_is_read():
    honest = '<row r="1"><c r="A1"><v>1</v></c><c><v>2</v></c></row><row><c r="B2" s="0"><v>3</v></c></row>'
    for part in ("xl/worksheets/sheet1.xml", "xl/ws/sheet1.xml"):
        xlsx.check_workbook(_raw_workbook(honest, part))
    assert xlsx.sheet_rows(_raw_workbook(honest))[:2] == [[1, 2], [None, 3]]


def test_far_cell_is_refused_before_the_sheet_opens():
    for call in (xlsx.workbook_rows, xlsx.sheet_visibility, lambda b: xlsx.sheet_rows(b, 0, max_rows=3, max_cols=3)):
        with pytest.raises(xlsx.WorkbookTooLarge, match="reaches column ZZ; 200 columns at most"):
            call(_far_column())
    with pytest.raises(xlsx.WorkbookTooLarge, match="reaches row 60,000; 50,000 rows at most"):
        xlsx.workbook_rows(_workbook({"A1": "x", "A60000": "y"}))
    # Round 2 audit (F), 2026-10-31: exactly at both per-tab bounds used to be read (10,000,200 dense cells from two
    # cells); the workbook's cell total refuses it now. This assertion changed: it pinned that unbounded read.
    with pytest.raises(xlsx.WorkbookTooLarge, match="tabs add up to 10,000,200 cells"):
        xlsx.workbook_rows(_workbook({"A1": "x", "GR50001": "y"}))


def test_part_count_and_unzipped_budget(monkeypatch):
    many = io.BytesIO()
    with zipfile.ZipFile(many, "w") as z:
        for i in range(201):
            z.writestr(f"p{i}", "x")
    with pytest.raises(xlsx.WorkbookTooLarge, match="more than 200 parts"):
        xlsx.sheet_visibility(many)
    monkeypatch.setattr(limits, "MAX_UNZIPPED_BYTES", 1000)
    with pytest.raises(xlsx.WorkbookTooLarge, match="when unzipped"):
        xlsx.sheet_visibility(_workbook({"A1": "x"}))
    with pytest.raises(zipfile.BadZipFile):  # not a zip at all: the old wording in school_bundle still applies
        xlsx.sheet_visibility(io.BytesIO(b"not a workbook"))


@pytest.mark.parametrize("reader", ["calamine", "openpyxl"])
def test_school_bundle_names_the_slot_and_skips_it(reader, monkeypatch):
    if reader == "openpyxl":
        monkeypatch.setattr(xlsx, "_calamine", lambda: None)
    elif xlsx._calamine() is None:
        # the gate's .venv has no python-calamine; the only reader with the allocation bug is exercised when it is on
        # the path (PYTHONPATH=<a dir holding the pinned wheel> .venv/bin/python -m pytest tests/test_xlsx_limits.py)
        pytest.skip("python-calamine is not installed")
    for sheet_data, where in CRAFTED.values():  # the crafted shapes are refused before the reader sees them
        with pytest.raises(xlsx.WorkbookTooLarge, match=f"reaches {where}"):
            xlsx.workbook_rows(_raw_workbook(sheet_data))
    bundle = load_school_bundle(conflict_sheets=_far_column())
    assert bundle.report.errors == [
        "Conflict Sheets: a tab reaches column ZZ; 200 columns at most. Delete the columns past the data and choose it again."
    ]
    assert "conflict_sheets" not in bundle.tabs_found
    assert bundle.sections.empty


def test_read_table_turns_it_into_one_error_issue():
    with pytest.raises(ValueError, match="reaches column ZZ"):
        ingest.read_table(_workbook({"A1": "x", "ZZ20000": "y"}, "sections.xlsx"))


# ---------- round 2 audit (F), 2026-10-31: the cells of every tab a read follows, added up -----------------------------

_NS = ('xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
       'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"')
_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/"
_HONEST_FAR = f"V{limits.MAX_XLSX_ROWS + 1}"  # a 50,000-row Students tab, header included, 22 columns: 1,100,022 cells
_HONEST = (limits.MAX_XLSX_ROWS + 1) * 22


def _sheet(cells=("A1",), merges=(), dimension=None) -> str:
    rows: dict[int, list[str]] = {}
    for ref in cells:
        rows.setdefault(int("".join(ch for ch in ref if ch.isdigit())), []).append(ref)
    body = "".join(f'<row r="{r}">' + "".join(f'<c r="{ref}"><v>1</v></c>' for ref in refs) + "</row>"
                   for r, refs in sorted(rows.items()))
    dim = f'<dimension ref="{dimension}"/>' if dimension else ""
    mc = ("<mergeCells>" + "".join(f'<mergeCell ref="{m}"/>' for m in merges) + "</mergeCells>") if merges else ""
    return f'<?xml version="1.0"?><worksheet {_NS}>{dim}<sheetData>{body}</sheetData>{mc}</worksheet>'


def _book(tabs: list[tuple[str, str | None]], parts: dict[str, str], workbook: str | None = None,
          name: str = "upload.xlsx", rels: str | None = None) -> io.BytesIO:
    """A hand-made workbook: ``tabs`` is [(tab name, relationship target)] in order (a None target is an r:id with no
    relationship), ``parts`` is {part name: xml}; ``workbook`` replaces xl/workbook.xml and ``rels`` the
    <Relationship> tags of xl/_rels/workbook.xml.rels, as written."""
    rels = rels if rels is not None else "".join(f'<Relationship Id="rId{i}" Type="{_REL}worksheet" Target="{t}"/>'
                   for i, (_, t) in enumerate(tabs, 1) if t is not None)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("[Content_Types].xml", _CT.format(part="xl/worksheets/sheet1.xml"))
        z.writestr("_rels/.rels", _RELS.format(kind="officeDocument", target="xl/workbook.xml"))
        z.writestr("xl/workbook.xml", workbook or f'<?xml version="1.0"?><workbook {_NS}><sheets>' + "".join(
            f'<sheet name="{n}" sheetId="{i}" r:id="rId{i}"/>' for i, (n, _) in enumerate(tabs, 1)) + "</sheets></workbook>")
        z.writestr("xl/_rels/workbook.xml.rels", '<?xml version="1.0"?><Relationships '
                   f'xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{rels}</Relationships>')
        for part, xml in parts.items():
            z.writestr(part, xml)
    buf.seek(0)
    buf.name = name
    return buf


def _too_many(cells: int) -> str:
    return f"tabs add up to {cells:,} cells, counted from A1"


def _too_many_error(label: str, cells: int) -> str:
    return (f"{label}: this workbook's tabs add up to {cells:,} cells, counted from A1 to each tab's last row and column "
            "(or each merged range in full); 2,000,000 at most. Delete the empty rows and columns past the data, or the tabs you don't need, and choose "
            "it again.")


def test_an_honest_50000_row_students_tab_plus_the_other_tabs_is_admitted():
    tabs = [("Students", "worksheets/sheet1.xml")] + [(f"9070{i} exemptions", f"worksheets/sheet{i + 2}.xml") for i in range(8)]
    parts = {"xl/worksheets/sheet1.xml": _sheet(["A1", _HONEST_FAR])}
    parts.update({f"xl/worksheets/sheet{i + 2}.xml": _sheet(["A1", "D2000"]) for i in range(8)})  # 8 x 8,000 cells
    xlsx.check_workbook(_book(tabs, parts))  # 1,100,022 + 64,000: inside 2,000,000


def test_tabs_each_inside_the_row_and_column_bounds_are_refused_once_they_add_up():
    one = {"xl/worksheets/sheet1.xml": _sheet(["A1", _HONEST_FAR])}
    xlsx.check_workbook(_book([("A", "worksheets/sheet1.xml")], one))
    two = {**one, "xl/worksheets/sheet2.xml": _sheet(["A1", _HONEST_FAR])}
    with pytest.raises(xlsx.WorkbookTooLarge, match=_too_many(2 * _HONEST)):
        xlsx.check_workbook(_book([("A", "worksheets/sheet1.xml"), ("B", "worksheets/sheet2.xml")], two))


def test_one_far_corner_cell_counts_the_whole_dense_range():
    with pytest.raises(xlsx.WorkbookTooLarge, match=_too_many(50_001 * 200)):  # two cells, A1 and GR50001
        xlsx.check_workbook(_book([("A", "worksheets/sheet1.xml")], {"xl/worksheets/sheet1.xml": _sheet(["A1", "GR50001"])}))


def test_one_part_listed_under_several_tab_names_counts_once_per_tab():
    part = {"xl/worksheets/sheet1.xml": _sheet(["A1", _HONEST_FAR])}
    with pytest.raises(xlsx.WorkbookTooLarge, match=_too_many(2 * _HONEST)):
        xlsx.check_workbook(_book([("A", "worksheets/sheet1.xml"), ("B", "worksheets/sheet1.xml")], part))
    many = _book([(f"T{i}", "worksheets/sheet1.xml") for i in range(limits.MAX_XLSX_SHEETS + 1)],
                 {"xl/worksheets/sheet1.xml": _sheet()})
    with pytest.raises(xlsx.WorkbookTooLarge, match="more than 200 tabs"):
        xlsx.check_workbook(many)


def test_the_relationship_decides_which_part_a_tab_costs():
    big, small = _sheet(["A1", _HONEST_FAR]), _sheet(["A1", "B2"])
    parts = {"xl/odd/place/data.bin": big, "xl/other/small.xml": small}
    # a relative target, and the same part spelled absolute: both tabs are the big part
    with pytest.raises(xlsx.WorkbookTooLarge, match=_too_many(2 * _HONEST)):
        xlsx.check_workbook(_book([("A", "odd/place/data.bin"), ("B", "/xl/odd/place/data.bin")], parts))
    with pytest.raises(xlsx.WorkbookTooLarge, match=_too_many(2 * _HONEST)):  # "..": a reader may normalize it
        xlsx.check_workbook(_book([("A", "odd/place/data.bin"), ("B", "other/../odd/place/data.bin")], parts))
    xlsx.check_workbook(_book([("A", "odd/place/data.bin"), ("B", "other/small.xml")], parts))  # _HONEST + 4
    # a tab whose relationship is missing, or leads to no part, costs the largest part
    for missing in (None, "worksheets/nowhere.xml"):
        with pytest.raises(xlsx.WorkbookTooLarge, match=_too_many(2 * _HONEST)):
            xlsx.check_workbook(_book([("A", "odd/place/data.bin"), ("B", missing)], parts))


def test_merged_ranges_reach_as_far_as_their_corner():
    def merged(ref):
        return _book([("Map", "worksheets/sheet1.xml")], {"xl/worksheets/sheet1.xml": _sheet(merges=[ref])})

    with pytest.raises(xlsx.WorkbookTooLarge, match=_too_many(50_001 * 200)):  # one cell, merged out to GR50001
        xlsx.check_workbook(merged("A1:GR50001"))
    with pytest.raises(xlsx.WorkbookTooLarge, match="reaches row 1,048,576"):
        xlsx.check_workbook(merged("A1:XFD1048576"))
    xlsx.check_workbook(merged("A1:A40"))


def test_a_curriculum_map_merge_is_refused_before_openpyxl_expands_it(monkeypatch):
    import openpyxl

    from scheduler.school_bundle import parse_curriculum_map

    def never(*args, **kwargs):
        raise AssertionError("openpyxl opened a refused workbook")

    monkeypatch.setattr(openpyxl, "load_workbook", never)
    monkeypatch.setattr(xlsx, "_calamine", lambda: None)  # the openpyxl path of sheet_visibility too
    cm = _book([("Map", "worksheets/sheet1.xml")], {"xl/worksheets/sheet1.xml": _sheet(merges=["A1:GR50001"])})
    bundle = load_school_bundle(curriculum_map=cm)
    assert bundle.report.errors == [_too_many_error("Curriculum map", 50_001 * 200)]
    assert bundle.programs.empty
    with pytest.raises(xlsx.WorkbookTooLarge, match=_too_many(50_001 * 200)):  # on its own, the parser checks first too
        parse_curriculum_map(cm)


def test_the_declared_dimension_and_the_real_cells_both_count():
    # the writer declares more than its cells: taken at its word
    declared = {"xl/worksheets/sheet1.xml": _sheet(dimension=f"A1:{_HONEST_FAR}"),
                "xl/worksheets/sheet2.xml": _sheet(dimension=f"A1:{_HONEST_FAR}")}
    with pytest.raises(xlsx.WorkbookTooLarge, match=_too_many(2 * _HONEST)):
        xlsx.check_workbook(_book([("A", "worksheets/sheet1.xml"), ("B", "worksheets/sheet2.xml")], declared))
    # it declares less than its cells: the cells win
    understated = {"xl/worksheets/sheet1.xml": _sheet(["A1", _HONEST_FAR], dimension="A1:B2"),
                   "xl/worksheets/sheet2.xml": _sheet(["A1", _HONEST_FAR], dimension="A1")}
    with pytest.raises(xlsx.WorkbookTooLarge, match=_too_many(2 * _HONEST)):
        xlsx.check_workbook(_book([("A", "worksheets/sheet1.xml"), ("B", "worksheets/sheet2.xml")], understated))
    with pytest.raises(xlsx.WorkbookTooLarge, match="reaches row 1,048,576"):
        xlsx.check_workbook(_book([("A", "worksheets/sheet1.xml")],
                                  {"xl/worksheets/sheet1.xml": _sheet(dimension="A1:XFD1048576")}))


def test_a_malformed_workbook_part_is_refused_not_half_counted():
    # expat stops at the stray "&", so the 60 tab entries after it would go uncounted; quick-xml reads on
    tabs = "".join(f'<sheet name="T{i}" sheetId="{i}" r:id="rId1"/>' for i in range(2, 62))
    workbook = (f'<?xml version="1.0"?><workbook {_NS}><sheets><sheet name="A" sheetId="1" r:id="rId1"/>a & b{tabs}'
                "</sheets></workbook>")
    buf = _book([("A", "worksheets/sheet1.xml")], {"xl/worksheets/sheet1.xml": _sheet(["A1", "D9"])}, workbook=workbook)
    with pytest.raises(zipfile.BadZipFile, match="xl/workbook.xml: a workbook part is not well-formed"):
        xlsx.check_workbook(buf)
    assert load_school_bundle(conflict_sheets=buf).report.errors == [
        "Conflict Sheets: this file is not an Excel workbook (.xlsx). Save it as .xlsx and choose it again."]
    # a second xl/workbook.xml with 60 tabs: which copy a reader takes is its own choice, so neither is trusted
    with pytest.warns(UserWarning, match="Duplicate name"):  # zipfile writes it, as a crafted upload would
        twice = _book([("A", "worksheets/sheet1.xml")], {"xl/worksheets/sheet1.xml": _sheet(["A1", "D9"]),
                                                        "xl/workbook.xml": workbook.replace("a & b", "")})
    with pytest.raises(zipfile.BadZipFile, match="xl/workbook.xml: this part is in the workbook twice"):
        xlsx.check_workbook(twice)


# Round 2 review, 2026-10-31: the check and the reader must resolve a tab to the same part, and only a SpreadsheetML
# zip is read at all.
def _tabs_xml(sheets: str) -> str:
    return f'<?xml version="1.0"?><workbook {_NS}><sheets>{sheets}</sheets></workbook>'


def _rel(rid: str, target: str) -> str:
    return f'<Relationship Id="{rid}" Type="{_REL}worksheet" Target="{target}"/>'


_BIG_SMALL = {"xl/worksheets/big.xml": _sheet(["A1", _HONEST_FAR]), "xl/worksheets/small.xml": _sheet(["A1", "B2"])}


def test_a_tab_with_a_second_prefixed_id_costs_the_larger_part_whichever_id_a_reader_follows():
    rels = _rel("rS", "worksheets/small.xml") + _rel("rB", "worksheets/big.xml")
    for ids in ('a:id="rS" r:id="rB"', 'r:id="rB" a:id="rS"', 'r:id="rS" a:id="rB"'):
        workbook = _tabs_xml("".join(f'<sheet xmlns:a="urn:x" name="T{i}" sheetId="{i}" {ids}/>' for i in (1, 2)))
        with pytest.raises(xlsx.WorkbookTooLarge, match=_too_many(2 * _HONEST)):
            xlsx.check_workbook(_book([], _BIG_SMALL, workbook=workbook, rels=rels))
    # two tabs on the small part only: 4 + 4 cells, plus the big part once (it is in the zip): admitted
    workbook = _tabs_xml("".join(f'<sheet name="T{i}" sheetId="{i}" r:id="rS"/>' for i in (1, 2)))
    xlsx.check_workbook(_book([], _BIG_SMALL, workbook=workbook, rels=rels))


def test_a_duplicate_relationship_id_costs_its_larger_target_and_too_many_relationships_are_refused():
    workbook = _tabs_xml("".join(f'<sheet name="T{i}" sheetId="{i}" r:id="rId1"/>' for i in (1, 2)))
    for pair in ((_rel("rId1", "worksheets/small.xml"), _rel("rId1", "worksheets/big.xml")),
                 (_rel("rId1", "worksheets/big.xml"), _rel("rId1", "worksheets/small.xml"))):
        with pytest.raises(xlsx.WorkbookTooLarge, match=_too_many(2 * _HONEST)):  # first or last: both cost the big one
            xlsx.check_workbook(_book([], _BIG_SMALL, workbook=workbook, rels="".join(pair)))
    # past the 1,000-relationship cap, the duplicate that would have pointed rId1 at the big part is not dropped
    filler = "".join(_rel(f"f{i}", "worksheets/small.xml") for i in range(999))
    rels = filler + _rel("rId1", "worksheets/small.xml") + _rel("rId1", "worksheets/big.xml")
    with pytest.raises(xlsx.WorkbookTooLarge, match="more than 1000 relationships"):
        xlsx.check_workbook(_book([], _BIG_SMALL, workbook=workbook, rels=rels))
    xlsx.check_workbook(_book([], _BIG_SMALL, workbook=workbook, rels=filler + _rel("rId1", "worksheets/small.xml")))


def _zip(parts: dict[str, str], name: str = "upload.xlsx") -> io.BytesIO:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for part, data in parts.items():
            z.writestr(part, data)
    buf.seek(0)
    buf.name = name
    return buf


_ODS_CONTENT = ('<?xml version="1.0"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"'
                ' xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:'
                'xmlns:text:1.0"><office:body><office:spreadsheet><table:table table:name="T"><table:table-row '
                'table:number-rows-repeated="60000"><table:table-cell table:number-columns-repeated="20" '
                'office:value-type="string"><text:p>x</text:p></table:table-cell></table:table-row></table:table>'
                "</office:spreadsheet></office:body></office:document-content>")


def test_an_opendocument_or_xlsb_zip_under_an_xlsx_name_is_refused_before_any_reader(monkeypatch):
    import base64

    from scheduler import webapi

    ods = {"mimetype": "application/vnd.oasis.opendocument.spreadsheet", "content.xml": _ODS_CONTENT}
    real = _book([("Sheet", "worksheets/sheet1.xml")], {"xl/worksheets/sheet1.xml": _sheet(["A1", "B2"])})
    with zipfile.ZipFile(real) as z:
        spreadsheetml = {i.filename: z.read(i).decode() for i in z.infolist()}
    shapes = {"OpenDocument": ods, "OpenDocument beside a SpreadsheetML workbook": {**spreadsheetml, **ods},
              "content.xml only": {"content.xml": _ODS_CONTENT}, "xlsb": {"xl/workbook.bin": "\x83\x01"},
              "xlsb beside xl/workbook.xml": {**spreadsheetml, "xl/workbook.bin": "\x83\x01"},
              "no xl/workbook.xml": {k: v for k, v in spreadsheetml.items() if k != "xl/workbook.xml"}}
    _NoReader.opened = 0
    monkeypatch.setattr(xlsx, "_calamine", lambda: _NoReader)
    for label, parts in shapes.items():
        with pytest.raises(zipfile.BadZipFile, match="this zip is not an .xlsx workbook"):
            xlsx.check_workbook(_zip(parts))
        with pytest.raises(zipfile.BadZipFile):
            xlsx.sheet_rows(_zip(parts))
        with pytest.raises(zipfile.BadZipFile):
            ingest.read_table(_zip(parts), derive=False)
        assert load_school_bundle(room_capacity=_zip(parts, "Rooms.xlsx")).report.errors == [
            "Room capacity: this file is not an Excel workbook (.xlsx). Save it as .xlsx and choose it again."], label
        spec = {"name": "sections.xlsx", "data": base64.b64encode(_zip(parts).getvalue()).decode()}
        assert webapi._prepare("sections", spec, None, [])[3].errors == [
            "could not read sections.xlsx; save it as .csv or .xlsx and try again"], label
    assert _NoReader.opened == 0
    xlsx.check_workbook(_zip(spreadsheetml))  # the same workbook without the other formats' parts is read


def test_overlapping_merged_ranges_each_count_in_full_and_their_number_is_bounded():
    def merged(merges, tabs=1):
        return _book([(f"T{i}", "worksheets/sheet1.xml") for i in range(tabs)],
                     {"xl/worksheets/sheet1.xml": _sheet(merges=merges)})

    xlsx.check_workbook(merged(["A1:GR2000"] * 5))  # 5 x 400,000 = 2,000,000: at the bound
    with pytest.raises(xlsx.WorkbookTooLarge, match=_too_many(6 * 400_000)):  # far corner GR2000, but 6 ranges in full
        xlsx.check_workbook(merged(["A1:GR2000"] * 6))
    with pytest.raises(xlsx.WorkbookTooLarge, match=_too_many(1000 * 400_000)):  # the review's 1.7 KB curriculum map
        xlsx.check_workbook(merged(["A1:GR2000"] * 1000))
    xlsx.check_workbook(merged(["B2:GR2001"] * 3))  # 3 x 2,000 x 199 = 1,194,000 on one tab
    with pytest.raises(xlsx.WorkbookTooLarge, match=_too_many(2 * 1_194_000)):  # per tab entry, like the cells
        xlsx.check_workbook(merged(["B2:GR2001"] * 3, tabs=2))
    xlsx.check_workbook(merged(["A1:A1"] * limits.MAX_XLSX_MERGES))
    with pytest.raises(xlsx.WorkbookTooLarge, match="this workbook has 20,001 merged ranges; 20,000 at most"):
        xlsx.check_workbook(merged(["A1:A1"] * (limits.MAX_XLSX_MERGES + 1)))
    with pytest.raises(xlsx.WorkbookTooLarge, match="this workbook has 20,002 merged ranges"):
        xlsx.check_workbook(merged(["A1:A1"] * 10_001, tabs=2))


def test_the_engine_function_memory_is_set_explicitly():
    import json
    import pathlib

    cfg = json.loads((pathlib.Path(__file__).resolve().parents[1] / "vercel.json").read_text())
    assert cfg["functions"]["api/engine.py"]["memory"] == 2048


class _NoReader:
    """Stands in for python-calamine, openpyxl and pandas: any open is a failure (the workbook is refused first)."""
    opened = 0

    @classmethod
    def from_filelike(cls, *args, **kwargs):
        cls.opened += 1
        raise AssertionError("a reader opened a refused workbook")

    from_path = from_filelike


def test_no_reader_is_asked_for_a_refused_workbook_on_any_path(monkeypatch):
    import base64

    import openpyxl
    import pandas as pd

    from scheduler import exports, webapi

    _NoReader.opened = 0
    monkeypatch.setattr(xlsx, "_calamine", lambda: _NoReader)
    monkeypatch.setattr(openpyxl, "load_workbook", _NoReader.from_filelike)
    monkeypatch.setattr(pd, "read_excel", _NoReader.from_filelike)
    two = {"xl/worksheets/sheet1.xml": _sheet(["A1", _HONEST_FAR]), "xl/worksheets/sheet2.xml": _sheet(["A1", _HONEST_FAR])}
    raw = _book([("Assignments", "worksheets/sheet1.xml"), ("B", "worksheets/sheet2.xml")], two).getvalue()

    def fresh(name="upload.xlsx"):
        b = io.BytesIO(raw)
        b.name = name
        return b

    readers = [xlsx.workbook_rows, xlsx.sheet_visibility, lambda b: xlsx.sheet_rows(b, 0, max_rows=3, max_cols=3)]
    for call in readers:
        with pytest.raises(xlsx.WorkbookTooLarge, match=_too_many(2 * _HONEST)):
            call(fresh())
    for name in ("schedule.xlsx", "schedule.xls", "schedule.csv"):  # whatever the name, the bytes decide
        for call in (ingest.read_table, lambda b: exports.import_rows(b, None)):
            with pytest.raises(xlsx.WorkbookTooLarge, match=_too_many(2 * _HONEST)):
                call(fresh(name))
    spec = {"name": "Room capacity.xlsx", "data": base64.b64encode(raw).decode()}
    assert webapi.op_room_sheet({"file": spec}) == {"rooms": [], "errors": [_too_many_error("Room capacity", 2 * _HONEST)],
                                                    "warnings": []}
    bundle = load_school_bundle(conflict_sheets=fresh(), curriculum_map=fresh(), room_capacity=fresh(), master_sheet=fresh())
    assert bundle.report.errors == [_too_many_error(label, 2 * _HONEST)
                                    for label in ("Conflict Sheets", "Curriculum map", "Room capacity", "Master sheet")]
    assert _NoReader.opened == 0


def test_xlsx_bytes_under_an_xls_or_csv_name_go_through_the_workbook_check(monkeypatch):
    import base64

    import pandas as pd

    from scheduler import webapi

    monkeypatch.setattr(pd, "read_excel", _NoReader.from_filelike)  # pandas' own engine is never the reader
    cells = ('<row r="1"><c r="A1" t="inlineStr"><is><t>course</t></is></c><c r="B1" t="inlineStr"><is><t>section</t>'
             '</is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>90707</t></is></c><c r="B2" t="inlineStr"><is>'
             "<t>A1</t></is></c></row>")
    raw = _book([("Sheet", "worksheets/sheet1.xml")],
                {"xl/worksheets/sheet1.xml": f'<?xml version="1.0"?><worksheet {_NS}><sheetData>{cells}</sheetData></worksheet>'}
                ).getvalue()
    for name in ("sections.xls", "sections.csv"):
        bio = webapi._decode_file("sections", {"name": name, "data": base64.b64encode(raw).decode()})
        assert ingest.read_table(bio, derive=False).to_dict("records") == [{"course": "90707", "section": "A1"}]
    with pytest.raises(webapi.PayloadError, match=r"old book.xls: this isn't a real Excel file"):
        webapi._decode_file("sections", {"name": "old book.xls", "data": base64.b64encode(b"course,section\n").decode()})
    old = io.BytesIO(b"course,section\n90707,A1\n")  # named .xls but not a zip: not read at all
    old.name = "sections.xls"
    with pytest.raises(ValueError, match="old .xls workbook; save it as .xlsx"):
        ingest.read_table(old)
    for stream, records in ((io.StringIO("course,section\nPK,A1\n"), [{"course": "PK", "section": "A1"}]),
                            (io.BytesIO(b"PKG,section\nx,A1\n"), [{"pkg": "x", "section": "A1"}])):
        stream.name = "sections.csv"  # a CSV whose first letters are PK is still a CSV
        assert ingest.read_table(stream, derive=False).to_dict("records") == records


def test_the_master_sheet_is_read_once_and_the_synthetic_school_still_converts(monkeypatch):
    from scheduler import school_bundle
    from scheduler.school_synth import workbooks_as_bytes

    books = workbooks_as_bytes(n_students=200)
    for data in books.values():
        xlsx.check_workbook(io.BytesIO(data))
    reads: list[str] = []
    real = school_bundle.workbook_rows

    def counting(source):
        reads.append(source.name)
        return real(source)

    monkeypatch.setattr(school_bundle, "workbook_rows", counting)
    files = {}
    for key, data in books.items():
        files[key] = io.BytesIO(data)
        files[key].name = f"{key}.xlsx"
    bundle = school_bundle.load_school_bundle(**files)
    assert sorted(reads) == ["conflict_sheets.xlsx", "master_sheet.xlsx", "room_capacity.xlsx"]  # the map is openpyxl's
    # the same convert as before the change (e5fee5a gives these counts and the same rows), plus the synthetic
    # school's TBA offering 93-861 A, kept as a section with no time since 2026-11-05 (one more section; its placement
    # is no longer an "unknown section" note, and the convert notes the section as TBA); 10 fewer exemption rows: an
    # EXEMPT cell exempts its own course only, no longer every course of a built-in group
    assert bundle.report.errors == []
    assert [len(bundle.students), len(bundle.sections), len(bundle.programs), len(bundle.rooms), len(bundle.exemptions),
            len(bundle.report.warnings)] == [200, 48, 83, 11, 22, 35]
    assert bundle.students.iloc[0][["andrew_id", "name", "program"]].tolist() == ["test001", "Test 001 Student", "MISMBI"]
    assert len(bundle.tabs_found["master_sheet"]) == 12 and "Students" in bundle.tabs_found["master_sheet"]
