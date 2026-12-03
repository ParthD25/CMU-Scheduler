"""Reading .xlsx cells.

python-calamine (a Rust reader, in requirements.txt) when it is installed: it reads a school workbook several times
faster than openpyxl and builds no per-cell Python objects. openpyxl stays as the fallback, and for writing. Both
paths give the same cells as openpyxl's ``iter_rows(values_only=True)`` did: cached formula values, ``None`` for an
empty cell, ``int`` for a whole number, ``datetime`` for a date, ``time`` for a time of day.
"""
from __future__ import annotations

import copy
import datetime
import posixpath
import re
import zipfile
from xml.parsers import expat

from . import limits


class WorkbookTooLarge(ValueError):
    """The .xlsx is past a bound in limits.py; the message is plain English and names only coordinates, never a cell."""


# A cell or row reference as python-calamine (quick-xml) reads it from a tag's r attribute: letters then digits. Any
# number of either is accepted so an odd writer is refused rather than missed; a longer-than-Excel reference is over the
# bound, not invisible (an honest file never needs more than 3 letters or 7 digits).
_REF = re.compile(r"\s*([A-Za-z]*)(\d+)\s*\Z")
_OVER = 10**8  # past every bound; stands in for a reference too long to be worth converting
_CHUNK = 1 << 20
# a sheetData start tag by local name, as calamine matches it; a part with none is never a sheet to the reader
_SHEETDATA = re.compile(rb"<(?:[^\s>/:]+:)?sheetData[\s>/]")


def _number(digits: str) -> int:
    return int(digits) if len(digits) <= 8 else _OVER


def _column_number(letters: str) -> int:
    if len(letters) > 4:
        return _OVER
    n = 0
    for ch in letters.upper():
        n = n * 26 + ord(ch) - 64
    return n


def _column_letters(n: int) -> str:
    out = ""
    while n > 0:
        n, rem = divmod(n - 1, 26)
        out = chr(65 + rem) + out
    return out


def _local(name: str) -> str:
    """The tag or attribute name without its namespace prefix: the reader takes <x:c r=...> as a cell."""
    return name.rpartition(":")[2]


def _corner(ref: str) -> tuple[int, int]:
    """The (row, column) of one end of a range reference such as "GR50001"; one that is not letters+digits is past
    every bound (refused, not guessed)."""
    m = _REF.match(ref)
    if not m or not m.group(1):
        return _OVER, _OVER
    return _number(m.group(2)), _column_number(m.group(1))


_MAX_RELS = 1000  # relationships kept per .rels part (a sheet's own hyperlinks can be many; the workbook's are ~tabs+5)


class _Extent:
    """The far row and column any cell of one part reaches: a cell's own reference when it has one, else its place in
    its row (a row's own r, else its place in the part). Fed one start tag at a time by the XML parser, so a ">" inside
    an attribute value or a prefixed tag is read as the real reader reads it, not as a regex guesses.
    Round 2 audit (F), 2026-10-31: a <mergeCell ref> and the <dimension ref> reach as far as their far corner too
    (openpyxl's full load makes a cell for every merged cell), and the tab entries (<sheet r:id>) and relationships
    (<Relationship Id Target>) are kept, so check_workbook can follow the workbook to the parts the reader builds.
    Round 2 review, 2026-10-31: a <sheet> keeps every prefixed id it carries (python-calamine matches the "r:id" spelling,
    openpyxl the relationships namespace, so a second "a:id" could point the check and the reader at different parts),
    a relationship Id keeps every target it is given (a duplicate Id is not trusted to resolve either way), a part past
    _MAX_RELS relationships says so instead of dropping the rest, and each merged range's own area is added up
    (openpyxl's full load and _merged_values do the work of every range, overlapping ones included)."""

    def __init__(self) -> None:
        self.row_no = self.cells_in_row = self.max_row = self.max_col = 0
        self.broken = False  # expat stopped at a fault: the tags after it were not seen
        self.sheets: list[tuple[str, ...]] = []  # the prefixed ids of each <sheet>, at most limits.MAX_XLSX_SHEETS + 1 kept
        self.rels: dict[str, set[str]] = {}  # Id -> every Target of the internal relationships, at most _MAX_RELS kept
        self.kept_rels = 0
        self.rels_over = False  # a relationship past _MAX_RELS was seen (and not kept)
        self.merges = self.merged = 0  # the <mergeCell> count and the sum of their areas
        self.books: list[str] = []  # the officeDocument targets (in _rels/.rels: where the workbook part is)

    @property
    def cells(self) -> int:
        """The cells a reader builds for this part: A1 to the far row and column (python-calamine), or every merged
        range's area added up when that is more (openpyxl's full load, overlapping ranges each in full)."""
        return max(self.max_row * self.max_col, self.merged)

    def _reach(self, ref: str) -> tuple[int, int]:
        rows, cols = [], []
        for end in ref.split(":"):
            row, col = _corner(end)
            rows.append(row)
            cols.append(col)
            self.max_row, self.max_col = max(self.max_row, row), max(self.max_col, col)
        return max(rows) - min(rows) + 1, max(cols) - min(cols) + 1

    def start(self, name: str, attrs: dict[str, str]) -> None:
        tag = _local(name)
        if tag == "mergeCell" or tag == "dimension":
            ref = next((v for k, v in attrs.items() if _local(k) == "ref"), None)
            if ref is not None:
                rows, cols = self._reach(ref)
                if tag == "mergeCell":
                    self.merges += 1
                    self.merged += rows * cols
            return
        if tag == "sheet":
            if len(self.sheets) <= limits.MAX_XLSX_SHEETS:
                self.sheets.append(tuple(v for k, v in attrs.items() if ":" in k and _local(k) == "id"))
            return
        if tag == "Relationship":
            if attrs.get("TargetMode") != "External" and "Id" in attrs:
                if self.kept_rels >= _MAX_RELS:
                    self.rels_over = True
                    return
                self.kept_rels += 1
                self.rels.setdefault(attrs["Id"], set()).add(attrs.get("Target", ""))
                if attrs.get("Type", "").endswith("/officeDocument"):
                    self.books.append(attrs.get("Target", ""))
            return
        if tag != "row" and tag != "c":
            return
        ref = attrs.get("r")
        if ref is None:
            ref = next((v for k, v in attrs.items() if _local(k) == "r"), None)
        if ref is None:
            letters = digits = ""
        else:
            m = _REF.match(ref)
            letters, digits = m.groups() if m else ("", str(_OVER))  # an r that is not letters+digits: refused, not guessed
        if tag == "row":
            self.row_no = _number(digits) if digits else self.row_no + 1
            self.cells_in_row = 0
            row = self.row_no
        else:
            self.cells_in_row += 1
            row = _number(digits) if digits else self.row_no
            self.max_col = max(self.max_col, _column_number(letters) if letters else self.cells_in_row)
        self.max_row = max(self.max_row, row)


def _scan_part(z: zipfile.ZipFile, info: zipfile.ZipInfo, budget: list[int]) -> _Extent:
    """One part streamed through expat (start tags only, nothing kept), its decompressed bytes taken off ``budget[0]``
    as they come out of the zip, whatever the directory claims. A part expat rejects is tolerated only when it has no
    <sheetData> (a picture, printer settings); one that does is refused as not an Excel workbook, because quick-xml
    would read what expat could not (it checks escapes, duplicate attributes and control characters only on demand, so a
    fault placed before the far cell would hide it from this scan and not from the reader). The reader stops at the directory's file_size and would then fail the CRC on an understated
    one; the copy with no size limit reads the stream to its real end so the count is of what the real reader inflates."""
    whole = copy.copy(info)
    whole.file_size = 1 << 62
    extent = _Extent()
    parser = expat.ParserCreate()
    parser.StartElementHandler = extent.start
    broken = sheet = False
    tail = b""  # the last bytes of the previous chunk, so a tag split across two chunks is still seen
    with z.open(whole) as part:
        while chunk := part.read(_CHUNK):
            budget[0] -= len(chunk)
            if budget[0] < 0:
                raise WorkbookTooLarge(f"this workbook is more than {limits.MAX_UNZIPPED_BYTES // 1_000_000} MB when unzipped")
            sheet = sheet or _SHEETDATA.search(tail + chunk) is not None
            tail = chunk[-32:]
            if not broken:
                try:
                    parser.Parse(chunk, False)
                except expat.ExpatError:
                    broken = True  # what was parsed before the fault still counts; the rest is read for its bytes and the tag
        if not broken:
            try:
                parser.Parse(b"", True)  # a part cut off mid-tag is a fault too
            except expat.ExpatError:
                broken = True
    if broken and sheet:
        raise zipfile.BadZipFile(f"{info.filename}: a worksheet part is not well-formed XML")
    extent.broken = broken
    return extent


def _rels_of(part: str) -> str:
    """The relationships part of ``part``: xl/workbook.xml -> xl/_rels/workbook.xml.rels."""
    folder, name = posixpath.split(part)
    return posixpath.join(folder, "_rels", name + ".rels")


def _candidates(book: str, target: str) -> set[str]:
    """Every part name a reader may take a relationship target to mean: openpyxl resolves it against the workbook's
    folder, python-calamine prefixes "xl/" unless it is there (and neither may normalize "..")."""
    if target.startswith("/"):
        return {target[1:], posixpath.normpath(target[1:])}
    joined = posixpath.join(posixpath.dirname(book), target)
    return {joined, posixpath.normpath(joined), target if target.startswith("xl/") else "xl/" + target}


def _dense_cells(extents: dict[str, _Extent]) -> tuple[int, int]:
    """The dense cells every read of the workbook may build: each tab entry of the workbook part (xl/workbook.xml, and
    the part _rels/.rels names if it is another) costs the part its relationship leads to, once per entry, so a part
    listed under 60 tab names costs 60 times; an entry that leads to no part costs the largest part. Hidden tabs count
    (sheet_rows reads any). Never less than every part once, in case a reader finds a sheet another way. An entry with
    several ids, or an Id with several targets, costs the most any of them leads to. Answers (cells, merged ranges),
    the merged ranges counted the same way."""
    largest = max((e.cells for e in extents.values()), default=0)
    most_merges = max((e.merges for e in extents.values()), default=0)
    root = extents.get("_rels/.rels")
    books = {"xl/workbook.xml"} | {posixpath.normpath(t.lstrip("/")) for t in (root.books if root else ())}
    entries = 0
    for part in {"_rels/.rels"} | books | {_rels_of(b) for b in books}:
        if part in extents and extents[part].broken:  # the tab entries after the fault would go uncounted
            raise zipfile.BadZipFile(f"{part}: a workbook part is not well-formed XML")
        if part in extents and extents[part].rels_over:  # the targets past the cap would go unread here, not there
            raise WorkbookTooLarge(f"this workbook has more than {_MAX_RELS} relationships; save it again from Excel "
                                   "and choose it again")
    merges = 0
    for book in books & extents.keys():
        sheets = extents[book].sheets
        if len(sheets) > limits.MAX_XLSX_SHEETS:
            raise WorkbookTooLarge(f"this workbook has more than {limits.MAX_XLSX_SHEETS} tabs; save a copy with only "
                                   "the data tabs and choose it again")
        rels = extents[_rels_of(book)].rels if _rels_of(book) in extents else {}
        for ids in sheets:
            parts: list[_Extent] = []
            missing = not ids
            for rid in ids:
                targets = rels.get(rid, ())
                missing = missing or not targets
                for target in targets:
                    found = [extents[p] for p in _candidates(book, target) if p in extents] if target else []
                    missing = missing or not found
                    parts += found
            entries += max([e.cells for e in parts] + ([largest] if missing else []))
            merges += max([e.merges for e in parts] + ([most_merges] if missing else []))
    return max(entries, sum(e.cells for e in extents.values())), max(merges, sum(e.merges for e in extents.values()))


def check_workbook(source) -> None:
    """Refuse an oversized .xlsx before any reader opens a sheet. python-calamine builds a dense range from the sheet's
    far corner before any row/column slice, so a 1.5 KB file with one cell at XFD1048576 takes gigabytes (and a failed
    allocation in Rust kills the process); the zip central directory and the cell coordinates in every worksheet part
    are checked first. Round 2 audit (F), 2026-10-31: merged ranges and the ``<dimension>`` tag count as far as they
    reach (a tab the writer says is larger than its cells is taken at its word, which only ever refuses more), and the
    dense cells of every tab entry are added up across the workbook (``_dense_cells``) against limits.MAX_XLSX_CELLS,
    so many tabs, or one part listed under many tab names, each inside the row and column bounds, are refused too.
    A non-zip raises zipfile.BadZipFile as before (school_bundle's "not an Excel workbook")."""
    _rewind(source)
    with zipfile.ZipFile(source) as z:
        infos = z.infolist()
        if len(infos) > limits.MAX_XLSX_PARTS:
            raise WorkbookTooLarge(f"this workbook has more than {limits.MAX_XLSX_PARTS} parts; save a copy with only "
                                   "the data tabs and choose it again")
        if sum(i.file_size for i in infos) > limits.MAX_UNZIPPED_BYTES:  # the cheap refusal; the stream below is the real one
            raise WorkbookTooLarge(f"this workbook is more than {limits.MAX_UNZIPPED_BYTES // 1_000_000} MB when unzipped")
        # ponytail: one streaming pass over every part per open (<= 0.5 s on the real Conflict Sheets); cache per source
        # if a slot is ever opened more than the ~8 times it is today. Every part is scanned, not only
        # xl/worksheets/*.xml: the reader follows the workbook's rels, so a sheet may live under any name; the other
        # parts hold no <row> or <c> tags and cost only the pass. A part expat rejects is tolerated only when it has no
        # <sheetData> (a picture, printer settings); one that does is refused as not an Excel workbook, because
        # quick-xml would read what expat could not.
        # Round 2 review, 2026-10-31: python-calamine sniffs the format from the bytes (xlsx, then xlsb, then
        # OpenDocument), so an .ods or .xlsb zip under an .xlsx name would be read with none of the bounds below. Only a
        # SpreadsheetML zip is admitted: xl/workbook.xml there, and no part the other two formats are read from.
        names = {i.filename for i in infos}
        if "xl/workbook.xml" not in names or names & {"content.xml", "mimetype", "xl/workbook.bin"}:
            raise zipfile.BadZipFile("this zip is not an .xlsx workbook (an OpenDocument or binary .xlsb file, or "
                                     "no xl/workbook.xml)")
        budget = [limits.MAX_UNZIPPED_BYTES]
        extents: dict[str, _Extent] = {}
        for info in infos:
            if info.filename in extents:  # which copy a reader takes is its own choice: neither is counted on trust
                raise zipfile.BadZipFile(f"{info.filename}: this part is in the workbook twice")
            extent = extents[info.filename] = _scan_part(z, info, budget)
            max_row, max_col = extent.max_row, extent.max_col
            if max_row > limits.MAX_XLSX_ROWS + 1:  # a header row plus the data rows
                raise WorkbookTooLarge(f"a tab reaches row {min(max_row, _OVER):,}; {limits.MAX_XLSX_ROWS:,} rows at most. "
                                       "Delete the rows below the data and choose it again")
            if max_col > limits.MAX_XLSX_COLUMNS:
                raise WorkbookTooLarge(f"a tab reaches column {_column_letters(min(max_col, 26**4))}; "
                                       f"{limits.MAX_XLSX_COLUMNS} columns at most. Delete the columns past the data and "
                                       "choose it again")
        cells, merges = _dense_cells(extents)
        if cells > limits.MAX_XLSX_CELLS:
            raise WorkbookTooLarge(f"this workbook's tabs add up to {cells:,} cells, counted from A1 to each tab's last "
                                   f"row and column (or each merged range in full); {limits.MAX_XLSX_CELLS:,} at most. "
                                   "Delete the empty rows and columns past the data, or the tabs you don't need, and "
                                   "choose it again")
        if merges > limits.MAX_XLSX_MERGES:
            raise WorkbookTooLarge(f"this workbook has {merges:,} merged ranges; {limits.MAX_XLSX_MERGES:,} at most. "
                                   "Unmerge the cells you don't need merged and choose it again")
    _rewind(source)


def calamine_cell(v):
    """A python-calamine cell as openpyxl would give it."""
    if v == "":
        return None
    if isinstance(v, float) and v.is_integer():
        return int(v)
    if isinstance(v, datetime.date) and not isinstance(v, datetime.datetime):
        return datetime.datetime(v.year, v.month, v.day)
    return v


def _calamine():
    try:
        from python_calamine import CalamineWorkbook
    except ImportError:  # pragma: no cover - the wheel is in requirements.txt
        return None
    return CalamineWorkbook


def _rewind(source):
    if hasattr(source, "seek"):
        source.seek(0)


def _open_calamine(CalamineWorkbook, source):
    if hasattr(source, "read"):
        _rewind(source)
        return CalamineWorkbook.from_filelike(source)
    return CalamineWorkbook.from_path(str(source))


def _rows_of(ws, max_rows: int | None, max_cols: int | None) -> list[list]:
    rows = ws.to_python(skip_empty_area=False)
    if max_rows is not None:
        rows = rows[:max_rows]
    return [[calamine_cell(v) for v in (r[:max_cols] if max_cols is not None else r)] for r in rows]


def sheet_rows(source, sheet: int | str = 0, max_rows: int | None = None, max_cols: int | None = None) -> list[list]:
    """One sheet's cells row by row (a path, or a file-like object, which is rewound first)."""
    check_workbook(source)
    CalamineWorkbook = _calamine()
    if CalamineWorkbook is not None:
        wb = _open_calamine(CalamineWorkbook, source)
        ws = wb.get_sheet_by_name(sheet) if isinstance(sheet, str) else wb.get_sheet_by_index(sheet)
        return _rows_of(ws, max_rows, max_cols)
    import openpyxl

    _rewind(source)
    wb = openpyxl.load_workbook(source, read_only=True, data_only=True)
    try:
        ws = wb[sheet] if isinstance(sheet, str) else wb.worksheets[sheet]
        rows = ws.iter_rows(max_col=max_cols, max_row=max_rows, values_only=True)
        return [list(r) for r in rows]
    finally:
        wb.close()


def sheet_visibility(source) -> list[tuple[str, bool]]:
    """Every sheet's (name, visible) in the workbook's order. Hidden and "very hidden" tabs are not visible
    (python-calamine: ``sheets_metadata[].visible``; openpyxl: ``sheet_state``)."""
    check_workbook(source)
    CalamineWorkbook = _calamine()
    if CalamineWorkbook is not None:
        wb = _open_calamine(CalamineWorkbook, source)
        states: dict[str, bool] = {}
        for meta in getattr(wb, "sheets_metadata", None) or []:
            state = str(getattr(meta, "visible", "Visible")).rsplit(".", 1)[-1]  # SheetVisibleEnum.Hidden -> Hidden
            states[meta.name] = state == "Visible"
        return [(name, states.get(name, True)) for name in wb.sheet_names]
    import openpyxl

    _rewind(source)
    wb = openpyxl.load_workbook(source, read_only=True, data_only=True)
    try:
        return [(ws.title, ws.sheet_state == "visible") for ws in wb.worksheets]
    finally:
        wb.close()


def hidden_sheets(source) -> list[str]:
    """The names of the hidden (and very hidden) tabs, in the workbook's order."""
    return [name for name, visible in sheet_visibility(source) if not visible]


def workbook_rows(source) -> dict[str, list[list]]:
    """Every visible sheet's rows, by sheet name, in the workbook's order. Hidden tabs are left out: a tab the office
    hid is not part of the file as they see it (``hidden_sheets`` names them so the skip can be reported)."""
    visible = [name for name, shown in sheet_visibility(source) if shown]  # check_workbook runs in there
    CalamineWorkbook = _calamine()
    if CalamineWorkbook is not None:
        wb = _open_calamine(CalamineWorkbook, source)
        return {name: _rows_of(wb.get_sheet_by_name(name), None, None) for name in visible}
    import openpyxl

    _rewind(source)
    wb = openpyxl.load_workbook(source, read_only=True, data_only=True)
    try:
        return {name: [list(r) for r in wb[name].iter_rows(values_only=True)] for name in visible}
    finally:
        wb.close()
