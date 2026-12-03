// node --test src/lib/xlsx.test.mjs  (Node >= 23.6 strips the types; fixtures are made and checked with openpyxl)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, test } from "node:test";
import * as xlsx from "./xlsx.ts";
import {
  HIGHLIGHT_RGB,
  listSheetNames,
  NO_STYLES_PART,
  OLE_FILE_MESSAGE,
  openXlsx,
  shiftFormula,
  unzipNamedFiles,
  withDocDescription,
  withHighlightStyles,
  withRecalcOnLoad,
  writeSimpleXlsx,
} from "./xlsx.ts";

// The repo venv, locally and in CI (round 10: npm run setup:py / uv pip sync fill it with the hashed lock).
const venv = join(import.meta.dirname, "../../.venv/bin/python");
const python = existsSync(venv) ? venv : "python3";
const dir = mkdtempSync(join(tmpdir(), "xlsx-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const py = (code, ...args) => execFileSync(python, ["-c", code, ...args], { encoding: "utf8" });
const bytes = (path) => new Uint8Array(readFileSync(path));

// openpyxl writes inline strings; to_shared moves them to xl/sharedStrings.xml, as Excel saves them.
const MAKE = `
import sys, re, datetime, zipfile, openpyxl
from openpyxl.styles import Font
wb = openpyxl.Workbook()
ws = wb.active
ws.title = "Students"
ws.append(["Andrew ID", "Program", "Full Name", "Email", "Gender", "Start"])
ws.append(["ab1", "BIDA", "Ada Lovelace", "ab1@example.edu", "F", datetime.time(9, 30)])
ws.append(["cd2", "MISM", "Alan Turing", "cd2@example.edu", "M", datetime.time(13, 0)])
ws.append(["ef3", "BIDA", "Grace Hopper", "ef3@example.edu", "F", datetime.time(15, 30)])
ws["A1"].font = Font(bold=True)
notes = wb.create_sheet("Notes")
notes.append(["Andrew ID", "Note"])
notes.append(["ab1", "Ada Lovelace"])  # strings another sheet uses must survive
wb.save(sys.argv[1] + "/in.xlsx")

def to_shared(path):
    with zipfile.ZipFile(path) as z:
        parts = {n: z.read(n) for n in z.namelist()}
    sst = []
    def shared(m):
        if m[2] not in sst: sst.append(m[2])
        return f'<c{m[1]} t="s"><v>{sst.index(m[2])}</v></c>'
    for n in [n for n in parts if n.startswith("xl/worksheets/")]:
        inline = r'<c([^>]*?) t="inlineStr"><is><t>(.*?)</t></is></c>'
        parts[n] = re.sub(inline, shared, parts[n].decode()).encode()
    ns = "http://schemas.openxmlformats.org"
    si = "".join(f"<si><t>{s}</t></si>" for s in sst)
    parts["xl/sharedStrings.xml"] = f'<sst xmlns="{ns}/spreadsheetml/2006/main">{si}</sst>'.encode()
    def add(name, end, xml): parts[name] = parts[name].replace(end, xml.encode() + end)
    add("xl/_rels/workbook.xml.rels", b"</Relationships>",
        f'<Relationship Id="rIdS" Type="{ns}/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>')
    add("[Content_Types].xml", b"</Types>", '<Override PartName="/xl/sharedStrings.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>')
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for n, d in parts.items(): z.writestr(n, d)
to_shared(sys.argv[1] + "/in.xlsx")
with zipfile.ZipFile(sys.argv[1] + "/many.zip", "w") as z:
    for i in range(201): z.writestr(f"f{i}.txt", "x")
with zipfile.ZipFile(sys.argv[1] + "/big.zip", "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("xl/big.bin", bytes(31_000_000))
`;
const CHECK = `
import sys, json, zipfile, openpyxl
src, out = sys.argv[1], sys.argv[2]
wb = openpyxl.load_workbook(out)
cell = lambda v: v.isoformat() if hasattr(v, "isoformat") else v
zin, zout = zipfile.ZipFile(src), zipfile.ZipFile(out)
blob = b"".join(zout.read(n) for n in zout.namelist()).decode("utf8")
print(json.dumps({
  "sheets": {ws.title: [[cell(v) for v in r] for r in ws.iter_rows(values_only=True)] for ws in wb.worksheets},
  "startFormat": wb["Students"]["F2"].number_format,
  "bold": wb["Students"]["A1"].font.b,
  "names": zout.namelist() == zin.namelist(),
  "changed": [n for n in zin.namelist() if zin.read(n) != zout.read(n)],
  "found": [s for s in json.loads(sys.argv[3]) if s in blob],
}))
`;
py(MAKE, dir);

test("drop PII columns, map IDs, keep everything else; openpyxl reads the result", async () => {
  const src = join(dir, "in.xlsx");
  const book = await openXlsx(bytes(src));
  assert.deepEqual(book.headers(), ["Andrew ID", "Program", "Full Name", "Email", "Gender", "Start"]);
  book.dropColumns(["C", "D"]);
  await book.mapColumn("A", async (v) => `s-${v} & <x>`);
  const out = join(dir, "out.xlsx");
  writeFileSync(out, await book.write());

  const secrets = ["Alan Turing", "Grace Hopper", "@example.edu", ">cd2<", ">ef3<"];
  const r = JSON.parse(py(CHECK, src, out, JSON.stringify(secrets)));
  assert.deepEqual(r.sheets.Students, [
    ["Andrew ID", "Program", null, null, "Gender", "Start"],
    ["s-ab1 & <x>", "BIDA", null, null, "F", "09:30:00"],
    ["s-cd2 & <x>", "MISM", null, null, "M", "13:00:00"],
    ["s-ef3 & <x>", "BIDA", null, null, "F", "15:30:00"],
  ]);
  assert.deepEqual(r.sheets.Notes, [["Andrew ID", "Note"], ["ab1", "Ada Lovelace"]]);
  assert.equal(r.startFormat, "h:mm:ss");
  assert.equal(r.bold, true);
  assert.ok(r.names, "same parts, same order");
  assert.deepEqual(r.changed.sort(), ["xl/sharedStrings.xml", "xl/worksheets/sheet1.xml"]);
  assert.deepEqual(r.found, [], "dropped and replaced values are gone from every part");

  const again = await openXlsx(bytes(out));
  assert.deepEqual(again.headers(), ["Andrew ID", "Program", "", "", "Gender", "Start"]);
  const ids = [];
  await again.mapColumn("A", (v) => (ids.push(v), v)); // reads the inline strings written above
  assert.deepEqual(ids, ["s-ab1 & <x>", "s-cd2 & <x>", "s-ef3 & <x>"]);
});

test("named sheet; unchanged workbook is returned as is", async () => {
  const input = bytes(join(dir, "in.xlsx"));
  const notes = await openXlsx(input, "Notes");
  assert.deepEqual(notes.headers(), ["Andrew ID", "Note"]);
  await notes.mapColumn("A", (v) => v);
  assert.equal(await notes.write(), input);
  await assert.rejects(openXlsx(input, "Assignments"), /no sheet named "Assignments"/);
});

test("guards: entry count, unzipped size, zip64, not a zip", async () => {
  await assert.rejects(openXlsx(bytes(join(dir, "many.zip"))), /more than 200 parts/);
  await assert.rejects(openXlsx(bytes(join(dir, "big.zip"))), /over 30 MB unzipped/);
  const z64 = bytes(join(dir, "in.xlsx"));
  new DataView(z64.buffer).setUint16(z64.length - 22 + 10, 0xffff, true); // EOCD total entries
  await assert.rejects(openXlsx(z64), /zip64/);
  await assert.rejects(openXlsx(new TextEncoder().encode("Andrew ID,Program\n")), /isn't a real Excel file|not an \.xlsx file/);
});


test("malicious column and row references are rejected before header allocation", async () => {
  for (const ref of ["ZZZZZZ1", "GS1", "A999999999", "A0", "broken"]) {
    const path = join(dir, "coordinate.xlsx");
    py(`
import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    parts = {n:z.read(n) for n in z.namelist()}
parts["xl/worksheets/sheet1.xml"] = parts["xl/worksheets/sheet1.xml"].replace(b'r="A1"', ('r="'+sys.argv[3]+'"').encode())
with zipfile.ZipFile(sys.argv[2], "w", zipfile.ZIP_DEFLATED) as z:
    for n,d in parts.items(): z.writestr(n,d)
`, join(dir, "in.xlsx"), path, ref);
    const book = await openXlsx(bytes(path));
    assert.throws(() => book.headers(), /columns|coordinate/, ref);
  }
});

test("writeSimpleXlsx builds sheets with headers and guards formula-looking text", async () => {
  const bytesOut = await writeSimpleXlsx([
    { name: "Audit", rows: [["ts", "actor", "action"], ["2026-10-17", "lead@example.edu", "move"]] },
    { name: "Diff", rows: [["andrew_id", "course"], ["test001", "=1+2"]] },
  ]);
  const path = join(dir, "simple.xlsx");
  writeFileSync(path, bytesOut);
  const audit = await openXlsx(bytes(path), "Audit");
  assert.deepEqual(audit.headers(), ["ts", "actor", "action"]);
  const diff = await openXlsx(bytes(path), "Diff");
  assert.equal(diff.table()[1].cells[1], "'=1+2");
});

// ---------- round 8 (QA F01, F02, F10, F15, W15, G02) ----------
// A master-like sheet: B2 prefilled with a text style, B3 absent (Excel writes no <c> for an empty unstyled cell),
// rows 4 and 5 absent, row 6 present. Two copies of the workbook: calcPr without fullCalcOnLoad, and no calcPr at all.
const MAKE_MASTER = `
import sys, re, zipfile, openpyxl
wb = openpyxl.Workbook()
ws = wb.active
ws.title = "Students"
ws.append(["Andrew ID", "95703 Database", "Note"])
ws.append(["x00000001", "A", "keep"])
ws.append(["x00000002", None, "x"])
ws["B2"].number_format = "@"
ws["A6"] = "x00000004"
wb.save(sys.argv[1] + "/master.xlsx")
def variant(name, fn):
    with zipfile.ZipFile(sys.argv[1] + "/master.xlsx") as z:
        parts = {n: z.read(n) for n in z.namelist()}
    parts["xl/workbook.xml"] = fn(parts["xl/workbook.xml"].decode()).encode()
    with zipfile.ZipFile(sys.argv[1] + "/" + name, "w", zipfile.ZIP_DEFLATED) as z:
        for n, d in parts.items(): z.writestr(n, d)
variant("calc_attr.xlsx", lambda x: re.sub(r'\\s*fullCalcOnLoad="1"', "", x))
variant("calc_none.xlsx", lambda x: re.sub(r"<calcPr[^>]*/>", "", x))
`;
const CHECK_MASTER = `
import sys, json, re, zipfile, openpyxl
out = sys.argv[1]
wb = openpyxl.load_workbook(out)
ws = wb["Students"]
z = zipfile.ZipFile(out)
sheet = z.read("xl/worksheets/sheet1.xml").decode()
print(json.dumps({
  "B2": ws["B2"].value, "B2fmt": ws["B2"].number_format,
  "B3": ws["B3"].value, "B3fmt": ws["B3"].number_format,
  "B5": ws["B5"].value, "A6": ws["A6"].value, "C3": ws["C3"].value,
  "workbook": z.read("xl/workbook.xml").decode(),
  "description": wb.properties.description,
  "rows": re.findall(r'<row r="(\\d+)"', sheet),
  "row3": re.findall(r'<c r="([A-Z]+3)"', sheet),
}))
`;
py(MAKE_MASTER, dir);

test("clearCells blanks a cell but keeps its style; a missing cell or row is created in order with the column's style", async () => {
  const book = await openXlsx(bytes(join(dir, "calc_attr.xlsx")), "Students");
  book.clearCells(["B2"]);
  book.setCells(new Map([["B3", "Q"], ["B5", "Z"]]));
  book.setDocDescription("TEST DATA · DRAFT · Run #3 v2");
  const out = join(dir, "master_out.xlsx");
  writeFileSync(out, await book.write());
  const r = JSON.parse(py(CHECK_MASTER, out));
  assert.equal(r.B2, null, "cleared: no value");
  assert.equal(r.B2fmt, "@", "cleared: style kept");
  assert.equal(r.B3, "Q", "created in an existing row");
  assert.equal(r.B3fmt, "@", "a created cell takes the column's sample style");
  assert.equal(r.B5, "Z", "created in a new row");
  assert.equal(r.A6, "x00000004");
  assert.equal(r.C3, "x");
  assert.deepEqual(r.rows, ["1", "2", "3", "5", "6"], "the new row sits between 3 and 6");
  assert.deepEqual(r.row3, ["A3", "B3", "C3"], "the new cell sits between A3 and C3");
  assert.match(r.workbook, /<calcPr[^>]*\sfullCalcOnLoad="1"/, "F02: Excel recalculates on open");
  assert.equal(r.description, "TEST DATA · DRAFT · Run #3 v2", "F10: the mark is in the document properties");
});

test("a workbook with no calcPr gets one, in schema order; an unchanged workbook is still returned as is", async () => {
  const input = bytes(join(dir, "calc_none.xlsx"));
  const book = await openXlsx(input, "Students");
  book.setCells(new Map([["C2", "changed"]]));
  const out = join(dir, "calc_none_out.xlsx");
  writeFileSync(out, await book.write());
  const r = JSON.parse(py(CHECK_MASTER, out));
  assert.match(r.workbook, /<\/definedNames>\s*<calcPr fullCalcOnLoad="1"\/>|<definedNames\s*\/>\s*<calcPr fullCalcOnLoad="1"\/>/);
  assert.equal(r.description, null, "no description unless asked");
  const untouched = await openXlsx(input, "Students");
  assert.equal(await untouched.write(), input);
});

// Review round 8, finding 6: Excel's filled-down formula is one shared formula; its master cell holds the text.
const MAKE_SHARED = `
import sys, re, zipfile, openpyxl
out = sys.argv[1]
w = openpyxl.Workbook(); s = w.active; s.title = 'Students'
s.append(['Andrew ID', 'Last', 'First', 'Label', '95703 Database'])
s.append(['x00000001', 'Aa', 'Bb', 'X', '95703 A'])
s.append(['x00000002', 'Cc', 'Dd', 'X', '95703 B'])
w.save(out + '/shared_src.xlsx')
z = zipfile.ZipFile(out + '/shared_src.xlsx'); parts = {n: z.read(n) for n in z.namelist()}; z.close()
sheet = parts['xl/worksheets/sheet1.xml'].decode()
sheet = re.sub(r'<c r="D2"[^>]*>.*?</c>', '<c r="D2" t="str"><f t="shared" ref="D2:D4" si="0">IF(B2="","",B2&amp;", "&amp;\\'Q1 data\\'!C2&amp;$A$1)</f><v>Aa, Bb</v></c>', sheet)
sheet = re.sub(r'<c r="D3"[^>]*>.*?</c>', '<c r="D3" t="str"><f t="shared" si="0"/><v>Cc, Dd</v></c>', sheet)
sheet = sheet.replace('</sheetData>', '<row r="4"><c r="D4" t="str"><f t="shared" si="0"/><v></v></c></row></sheetData>')
parts['xl/worksheets/sheet1.xml'] = sheet.encode()
with zipfile.ZipFile(out + '/shared.xlsx', 'w', zipfile.ZIP_DEFLATED) as zz:
    for n, b in parts.items(): zz.writestr(n, b)
`;

test("clearing or overwriting a shared formula's master gives every other cell of it its own formula", async () => {
  py(MAKE_SHARED, dir);
  for (const [name, edit] of [
    ["clear", (book) => book.clearCells(["D2"])],
    ["set", (book) => book.setCells(new Map([["D2", "Typed"]]))],
  ]) {
    const book = await openXlsx(bytes(join(dir, "shared.xlsx")), "Students");
    edit(book);
    const out = join(dir, `shared_${name}.xlsx`);
    writeFileSync(out, await book.write());
    const r = JSON.parse(py(`
import sys, json, zipfile, openpyxl
sheet = zipfile.ZipFile(sys.argv[1]).read('xl/worksheets/sheet1.xml').decode()
s = openpyxl.load_workbook(sys.argv[1])['Students']
print(json.dumps({'shared': 't="shared"' in sheet, 'D2': s['D2'].value, 'D3': s['D3'].value, 'D4': s['D4'].value}))`, out));
    assert.equal(r.shared, false, `${name}: no dependent is left pointing at a master that is gone`);
    assert.equal(r.D2, name === "clear" ? null : "Typed");
    assert.equal(r.D3, `=IF(B3="","",B3&", "&'Q1 data'!C3&$A$1)`);
    assert.equal(r.D4, `=IF(B4="","",B4&", "&'Q1 data'!C4&$A$1)`);
  }
  // a dependent edited away and the master kept: nothing else changes
  const book = await openXlsx(bytes(join(dir, "shared.xlsx")), "Students");
  book.clearCells(["D3"]);
  const out = join(dir, "shared_dep.xlsx");
  writeFileSync(out, await book.write());
  const sheet = py(`import sys, zipfile; print(zipfile.ZipFile(sys.argv[1]).read('xl/worksheets/sheet1.xml').decode())`, out);
  assert.match(sheet, /<c r="D2" t="str"><f t="shared" ref="D2:D4" si="0">/);
  assert.match(sheet, /<c r="D4" t="str"><f t="shared" si="0"\/>/);
});

test("shiftFormula moves relative references only", () => {
  assert.equal(shiftFormula("B2+$C$3+$D4+E$5", 2, 1), "C4+$C$3+$D6+F$5");
  assert.equal(shiftFormula('IF(A1="B2","A1:C3",SUM(A1:C3))', 1, 0), 'IF(A2="B2","A1:C3",SUM(A2:C4))');
  assert.equal(shiftFormula("'Q1 data'!B2+Sheet1!B2+Q1!B2", 1, 0), "'Q1 data'!B3+Sheet1!B3+Q1!B3");
  assert.equal(shiftFormula("LOG10(A1)+ATAN2(B1,C1)+_xlfn.XLOOKUP(A1,B:B,C:C)", 3, 0), "LOG10(A4)+ATAN2(B4,C4)+_xlfn.XLOOKUP(A4,B:B,C:C)");
  assert.equal(shiftFormula("SUM(B:C)+SUM(2:3)+SUM($B:B)", 1, 1), "SUM(C:D)+SUM(3:4)+SUM($B:C)");
  assert.equal(shiftFormula("A1*1E5+Rate2024", 1, 0), "A2*1E5+Rate2024");
  assert.equal(shiftFormula("A2", -2, 0), "#REF!");
  assert.equal(shiftFormula("A1", 0, 0), "A1");
});

test("withRecalcOnLoad and withDocDescription on the XML alone", () => {
  assert.equal(withRecalcOnLoad('<workbook><sheets/><calcPr calcId="1"/></workbook>'), '<workbook><sheets/><calcPr calcId="1" fullCalcOnLoad="1"/></workbook>');
  assert.equal(withRecalcOnLoad('<workbook><sheets/><calcPr calcId="1" fullCalcOnLoad="0"/></workbook>'), '<workbook><sheets/><calcPr calcId="1" fullCalcOnLoad="1"/></workbook>');
  const already = '<workbook><sheets/><calcPr fullCalcOnLoad="1"/></workbook>';
  assert.equal(withRecalcOnLoad(already), already);
  assert.equal(withRecalcOnLoad("<workbook><sheets><sheet/></sheets><definedNames/></workbook>"), '<workbook><sheets><sheet/></sheets><definedNames/><calcPr fullCalcOnLoad="1"/></workbook>');
  assert.equal(withRecalcOnLoad("<workbook><sheets><sheet/></sheets></workbook>"), '<workbook><sheets><sheet/></sheets><calcPr fullCalcOnLoad="1"/></workbook>');
  const core = '<cp:coreProperties xmlns:cp="x" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>a</dc:creator><dc:description>old</dc:description></cp:coreProperties>';
  assert.equal(withDocDescription(core, "new & <mark>"), '<cp:coreProperties xmlns:cp="x" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>a</dc:creator><dc:description>new &amp; &lt;mark&gt;</dc:description></cp:coreProperties>');
  assert.equal(withDocDescription('<cp:coreProperties xmlns:cp="x"><dc:creator>a</dc:creator></cp:coreProperties>', "m"), '<cp:coreProperties xmlns:cp="x" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>a</dc:creator><dc:description>m</dc:description></cp:coreProperties>');
  assert.equal(withDocDescription('<cp:coreProperties xmlns:cp="x"/>', "m"), '<cp:coreProperties xmlns:cp="x" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:description>m</dc:description></cp:coreProperties>');
  // review round 8, finding 4: "" removes an old description and adds nothing
  assert.equal(withDocDescription(core, ""), '<cp:coreProperties xmlns:cp="x" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>a</dc:creator></cp:coreProperties>');
  const none = '<cp:coreProperties xmlns:cp="x"><dc:creator>a</dc:creator></cp:coreProperties>';
  assert.equal(withDocDescription(none, ""), none);
  assert.equal(withDocDescription('<cp:coreProperties xmlns:cp="x"/>', ""), '<cp:coreProperties xmlns:cp="x"/>');
});

test("W15: an OLE file (password-protected workbook or old .xls) gets its own message", async () => {
  const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0, 0, 0, 0, 0]);
  await assert.rejects(openXlsx(ole), new RegExp(OLE_FILE_MESSAGE.replace(/[.]/g, "\\.")));
  await assert.rejects(listSheetNames(ole), /password-protected or an old \.xls/);
  assert.equal(OLE_FILE_MESSAGE, "This file is password-protected or an old .xls. Remove the password or save it as .xlsx.");
});

test("G02: writeUpload keeps the original tab name when asked, else Data", async () => {
  const input = bytes(join(dir, "in.xlsx"));
  const kept = await (await openXlsx(input, "Notes", { sheetTitle: true })).writeUpload();
  assert.deepEqual(await listSheetNames(kept), ["Notes"]);
  const named = await (await openXlsx(input, "Notes", { sheetTitle: "Roster [1]" })).writeUpload();
  assert.deepEqual(await listSheetNames(named), ["Roster -1-"]);
  const plain = await (await openXlsx(input, "Notes")).writeUpload();
  assert.deepEqual(await listSheetNames(plain), ["Data"]);
});

// ---------- round 8.1 (C1): restyled blanks and the highlight are opt-in ----------
const MAKE_STYLED_BLANK = `
import sys, openpyxl
from openpyxl.styles import PatternFill
wb = openpyxl.Workbook(); ws = wb.active; ws.title = "Students"
ws.append(["Andrew ID", "95703 Database", "Note"])
ws.append(["test0001", "A", "keep"])
ws.append(["test0002", None, "x"])
ws["B2"].fill = PatternFill("solid", fgColor="FFD9D2E9")
ws["B3"].fill = PatternFill("solid", fgColor="FFFFFFFF")
wb.save(sys.argv[1] + "/styled_blank.xlsx")
`;
const READ_STYLED_BLANK = `
import sys, json, zipfile, openpyxl
src, out = sys.argv[1], sys.argv[2]
ws = openpyxl.load_workbook(out)["Students"]
zin, zout = zipfile.ZipFile(src), zipfile.ZipFile(out)
fill = lambda c: c.fill.fgColor.rgb if c.fill.fill_type == "solid" else None
print(json.dumps({"B2": fill(ws["B2"]), "B3": fill(ws["B3"]), "B3v": ws["B3"].value,
  "changed": sorted(n for n in zin.namelist() if zin.read(n) != zout.read(n))}))
`;
py(MAKE_STYLED_BLANK, dir);
// openpyxl already writes fullCalcOnLoad, so xl/workbook.xml may or may not change: left out of these comparisons
const parts = (r) => r.changed.filter((n) => n !== "xl/workbook.xml");

test("C1: setCells keeps a styled blank's own style unless restyleBlanks is asked for; only the sheet changes", async () => {
  const src = join(dir, "styled_blank.xlsx");
  const plain = await openXlsx(bytes(src), "Students");
  plain.setCells(new Map([["B3", "B"]]));
  writeFileSync(join(dir, "blank_plain.xlsx"), await plain.write());
  const a = JSON.parse(py(READ_STYLED_BLANK, src, join(dir, "blank_plain.xlsx")));
  assert.equal(a.B3v, "B");
  assert.equal(a.B3, "FFFFFFFF", "today's behaviour: the blank keeps its own (white) style");
  assert.deepEqual(parts(a), ["xl/worksheets/sheet1.xml"], "no styles part written");

  const restyled = await openXlsx(bytes(src), "Students");
  restyled.setCells(new Map([["B3", "B"]]), { restyleBlanks: true });
  writeFileSync(join(dir, "blank_restyled.xlsx"), await restyled.write());
  const b = JSON.parse(py(READ_STYLED_BLANK, src, join(dir, "blank_restyled.xlsx")));
  assert.equal(b.B3, "FFD9D2E9", "restyleBlanks: the column's prefilled look");
  assert.equal(b.B2, "FFD9D2E9");
  assert.deepEqual(parts(b), ["xl/worksheets/sheet1.xml"], "restyling uses the styles already there");

  const lit = await openXlsx(bytes(src), "Students");
  lit.setCells(new Map([["B3", "B"]]), { restyleBlanks: true });
  assert.deepEqual(lit.highlightCells(["B3", "Z99"]), { highlighted: 1, skipped: null }, "a ref the sheet lacks is skipped");
  writeFileSync(join(dir, "blank_lit.xlsx"), await lit.write());
  const c = JSON.parse(py(READ_STYLED_BLANK, src, join(dir, "blank_lit.xlsx")));
  assert.equal(c.B3, HIGHLIGHT_RGB);
  assert.equal(c.B2, "FFD9D2E9", "a cell not highlighted keeps its look");
  assert.deepEqual(parts(c), ["xl/styles.xml", "xl/worksheets/sheet1.xml"]);
});

test("C1: Upload's edits (drop, map) still change only the sheet and the shared strings", async () => {
  const src = join(dir, "in.xlsx");
  const book = await openXlsx(bytes(src));
  book.dropColumns(["D"]);
  await book.mapColumn("A", (v) => `s-${v}`);
  const out = join(dir, "upload_only.xlsx");
  writeFileSync(out, await book.write());
  const r = JSON.parse(py(CHECK, src, out, "[]"));
  assert.deepEqual(r.changed.sort(), ["xl/sharedStrings.xml", "xl/worksheets/sheet1.xml"]);
});

test("C1: a workbook without a styles part is not highlighted, and says so", async () => {
  const simple = await writeSimpleXlsx([{ name: "Students", rows: [["Andrew ID", "95703 Database"], ["test0001", "A"]] }]);
  const book = await openXlsx(simple, "Students");
  book.setCells(new Map([["B2", "B"]]));
  assert.deepEqual(book.highlightCells(["B2"]), { highlighted: 0, skipped: NO_STYLES_PART });
  const files = await unzipNamedFiles(await book.write());
  assert.ok(!files.some((f) => f.name === "xl/styles.xml"), "no styles part is invented");
});

test("C1: withHighlightStyles adds one fill and, per base, its look again and its copy, keeping a namespace prefix", () => {
  const xml =
    '<x:styleSheet xmlns:x="m"><x:fills count="2"><x:fill><x:patternFill/></x:fill><x:fill><x:patternFill patternType="gray125"/></x:fill></x:fills>' +
    '<x:cellStyleXfs count="1"><x:xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></x:cellStyleXfs>' +
    '<x:cellXfs count="2"><x:xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><x:xf numFmtId="49" fontId="1" fillId="1" borderId="2" xfId="0" applyFill="0"><x:alignment wrapText="1"/></x:xf></x:cellXfs></x:styleSheet>';
  const r = withHighlightStyles(xml, [1, 0, 1]);
  assert.deepEqual([...r.styleFor], [[1, 3], [0, 5]]);
  assert.match(r.xml, /<x:fills count="3">.*<x:fill><x:patternFill patternType="solid"><x:fgColor rgb="FFFFF2CC"\/><x:bgColor indexed="64"\/><\/x:patternFill><\/x:fill><\/x:fills>/);
  assert.match(r.xml, /<x:cellXfs count="6">/);
  assert.match(
    r.xml,
    /<x:xf numFmtId="49" fontId="1" fillId="1" borderId="2" xfId="0" applyFill="0"><x:alignment wrapText="1"\/><\/x:xf><x:xf numFmtId="49" fontId="1" fillId="2" borderId="2" xfId="0" applyFill="1"><x:alignment wrapText="1"\/><\/x:xf><x:xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"\/><x:xf numFmtId="0" fontId="0" fillId="2" borderId="0" xfId="0" applyFill="1"\/><\/x:cellXfs>/,
  );
  assert.match(r.xml, /<x:cellStyleXfs count="1"><x:xf numFmtId="0" fontId="0" fillId="0" borderId="0"\/><\/x:cellStyleXfs>/, "cellStyleXfs untouched");
  assert.equal(withHighlightStyles("<styleSheet/>", [0]), null);
});

// ---------- round 8.1 review F1: an earlier highlighted download used again ----------
test("F1: highlightBases maps each highlighted copy to the exact style it came from, even when styles differ only by fill", () => {
  // 0 default, 1 purple, 2 white: the same font, border and format, so only the fill tells them apart
  const { highlightBases } = xlsx;
  assert.equal(typeof highlightBases, "function");
  const xml =
    '<styleSheet><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFD9D2E9"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFFFFF"/></patternFill></fill></fills>' +
    '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="0" fillId="2" borderId="0" xfId="0" applyFill="1"/><xf numFmtId="0" fontId="0" fillId="3" borderId="0" xfId="0" applyFill="1"/></cellXfs></styleSheet>';
  assert.deepEqual([...highlightBases(xml)], [], "nothing highlighted yet");
  const lit = withHighlightStyles(xml, [1, 2, 0]);
  assert.deepEqual([...lit.styleFor], [[1, 4], [2, 6], [0, 8]]);
  assert.deepEqual([...highlightBases(lit.xml)], [[4, 1], [6, 2], [8, 0]], "the purple copy goes back to purple, not the default or the white");
  // highlighted again (a FINAL from a DRAFT): the new copies of the old copies' bases map back the same way
  const again = withHighlightStyles(lit.xml, [1]);
  assert.deepEqual([...highlightBases(again.xml)], [[4, 1], [6, 2], [8, 0], [10, 1]]);
  // the workbook's own yellow (no copy pair before it) is not taken for the app's
  const own = xml.replace('<fills count="4">', '<fills count="5">').replace("</fills>", '<fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/><bgColor indexed="64"/></patternFill></fill></fills>')
    .replace('<cellXfs count="3">', '<cellXfs count="4">').replace("</cellXfs>", '<xf numFmtId="0" fontId="1" fillId="4" borderId="0" xfId="0" applyFill="1"/></cellXfs>');
  assert.deepEqual([...highlightBases(own)], []);
});

test("F1: clearHighlights puts cells on a highlighted copy back on their own style before new edits", async () => {
  const src = join(dir, "styled_blank.xlsx");
  const first = await openXlsx(bytes(src), "Students");
  first.setCells(new Map([["B3", "B"]]), { restyleBlanks: true });
  assert.deepEqual(first.highlightCells(["B3"]), { highlighted: 1, skipped: null });
  const draft = await first.write();
  const again = await openXlsx(draft, "Students");
  assert.equal(again.clearHighlights(), 1, "B3 moves back");
  writeFileSync(join(dir, "cleared.xlsx"), await again.write());
  const r = JSON.parse(py(READ_STYLED_BLANK, src, join(dir, "cleared.xlsx")));
  assert.deepEqual([r.B2, r.B3, r.B3v], ["FFD9D2E9", "FFD9D2E9", "B"], "B3 keeps its value and the column's purple, not the yellow");
  const fresh = await openXlsx(bytes(src), "Students");
  assert.equal(fresh.clearHighlights(), 0, "a workbook never highlighted is left alone");
  assert.ok(Buffer.from(await fresh.write()).equals(readFileSync(src)), "and written back byte for byte");
});

// ---------- round 8.1 review F4: a styles part without <fills> or <cellXfs> ----------
const MAKE_NO_FILLS = `
import sys, re, zipfile, openpyxl
wb = openpyxl.Workbook(); ws = wb.active; ws.title = "Students"
ws.append(["Andrew ID", "95703 Database"]); ws.append(["test0001", "A"]); ws.append(["test0002", None])
wb.save(sys.argv[1] + "/with_fills.xlsx")
zin = zipfile.ZipFile(sys.argv[1] + "/with_fills.xlsx"); parts = {n: zin.read(n) for n in zin.namelist()}; zin.close()
def strip(name, tag):
    out = dict(parts)
    out["xl/styles.xml"] = re.sub(rb"<" + tag + rb"\\b.*?</" + tag + rb">", b"", parts["xl/styles.xml"], flags=re.S)
    assert out["xl/styles.xml"] != parts["xl/styles.xml"]
    with zipfile.ZipFile(sys.argv[1] + "/" + name, "w", zipfile.ZIP_DEFLATED) as z:
        for n, d in out.items(): z.writestr(n, d)
strip("no_fills.xlsx", b"fills")
strip("no_cellxfs.xlsx", b"cellXfs")
`;
const READ_B3 = `
import sys, json, openpyxl
c = openpyxl.load_workbook(sys.argv[1])["Students"]["B3"]
print(json.dumps({"v": c.value, "fill": c.fill.fgColor.rgb if c.fill.fill_type == "solid" else None}))
`;
py(MAKE_NO_FILLS, dir);

test("F4: a styles part without <fills> gets the reserved fills and the highlight; without <cellXfs> it says so plainly", async () => {
  const book = await openXlsx(bytes(join(dir, "no_fills.xlsx")), "Students");
  book.setCells(new Map([["B3", "B"]]));
  assert.deepEqual(book.highlightCells(["B3"]), { highlighted: 1, skipped: null });
  writeFileSync(join(dir, "no_fills_lit.xlsx"), await book.write());
  assert.deepEqual(JSON.parse(py(READ_B3, join(dir, "no_fills_lit.xlsx"))), { v: "B", fill: HIGHLIGHT_RGB });

  const r = withHighlightStyles('<a:styleSheet><a:fonts count="1"><a:font/></a:fonts><a:cellXfs count="1"><a:xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></a:cellXfs></a:styleSheet>', [0]);
  assert.match(
    r.xml,
    /<\/a:fonts><a:fills count="3"><a:fill><a:patternFill patternType="none"\/><\/a:fill><a:fill><a:patternFill patternType="gray125"\/><\/a:fill><a:fill><a:patternFill patternType="solid"><a:fgColor rgb="FFFFF2CC"\/><a:bgColor indexed="64"\/><\/a:patternFill><\/a:fill><\/a:fills><a:cellXfs count="3">/,
    "the reserved fills first, in schema order, then the highlight as fill 2",
  );
  assert.deepEqual([...r.styleFor], [[0, 2]]);
  assert.match(r.xml, /<a:xf numFmtId="0" fontId="0" fillId="2" borderId="0" xfId="0" applyFill="1"\/><\/a:cellXfs>/);

  const noXfs = await openXlsx(bytes(join(dir, "no_cellxfs.xlsx")), "Students");
  noXfs.setCells(new Map([["B3", "B"]]));
  const skipped = noXfs.highlightCells(["B3"]);
  assert.deepEqual(skipped, { highlighted: 0, skipped: xlsx.NO_CELL_STYLES });
  assert.match(skipped.skipped, /has no list of cell styles/);
  assert.notEqual(skipped.skipped, NO_STYLES_PART, "the part is there, so it does not say there is none");
});

// ---------- round 8.2 (F10): a notice tab, added last and opened first, and found again by its A1 ----------
// The template: courses (the tab it opens on, the selected one), Students, Notes; a print area on Students, a name local
// to Notes and a global name, so kept or moved localSheetIds show. Copies: parts renamed (sheet5, sheet9, sheet7), an
// office tab named Draft and one with a 30-character name, macro-enabled, Strict relationship and namespace URIs, and
// padded to 200 and 199 zip entries.
const MAKE_NOTICE = String.raw`
import sys, zipfile, openpyxl
from openpyxl.workbook.defined_name import DefinedName
d = sys.argv[1]

def base(path, extra=()):
    wb = openpyxl.Workbook()
    c = wb.active; c.title = "courses"; c.append(["Course", "Max"]); c.append(["95703 A", 40])
    s = wb.create_sheet("Students"); s.append(["Andrew ID", "95703 Database"]); s.append(["test0001", "A"])
    n = wb.create_sheet("Notes"); n.append(["Andrew ID", "Note"]); n.append(["test0001", "kept"])
    for name in extra:
        wb.create_sheet(name).append(["Office notes"])
    for ws in wb.worksheets:
        ws.sheet_view.tabSelected = ws is c
    wb.active = 0
    s.print_area = "A1:B2"
    n.defined_names["LocalNote"] = DefinedName("LocalNote", attr_text="Notes!$B$2")
    wb.defined_names["Everywhere"] = DefinedName("Everywhere", attr_text="Students!$A$1")
    wb.save(path)

base(d + "/notice_base.xlsx")
base(d + "/notice_office.xlsx", extra=("Draft", "SYNTHETIC DEMO DATA · TEST RUN"))

def variant(name, fn):
    with zipfile.ZipFile(d + "/notice_base.xlsx") as z:
        parts = {n: z.read(n) for n in z.namelist()}
    with zipfile.ZipFile(d + "/" + name, "w", zipfile.ZIP_DEFLATED) as z:
        for n, b in fn(parts).items():
            z.writestr(n, b)

def renamed(parts):
    out = {}
    for n, b in parts.items():
        for a, to in (("sheet1.xml", "sheet5.xml"), ("sheet2.xml", "sheet9.xml"), ("sheet3.xml", "sheet7.xml")):
            n = n.replace("worksheets/" + a, "worksheets/" + to)
            b = b.replace(b"worksheets/" + a.encode(), b"worksheets/" + to.encode())
        out[n] = b
    return out

def macro(parts):
    t = parts["[Content_Types].xml"]
    parts["[Content_Types].xml"] = t.replace(b"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
                                             b"application/vnd.ms-excel.sheet.macroEnabled.main+xml")
    assert parts["[Content_Types].xml"] != t
    return parts

def strict(parts):
    rels = "xl/_rels/workbook.xml.rels"
    parts[rels] = parts[rels].replace(b"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet",
                                      b"http://purl.oclc.org/ooxml/officeDocument/relationships/worksheet")
    parts["xl/workbook.xml"] = parts["xl/workbook.xml"].replace(b'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"',
                                                                b'xmlns="http://purl.oclc.org/ooxml/spreadsheetml/main"')
    return parts

def padded(total):
    def fn(parts):
        for i in range(total - len(parts)):
            parts[f"customXml/pad{i}.bin"] = b"x"
        return parts
    return fn

variant("notice_renamed.xlsx", renamed)
variant("notice_macro.xlsm", macro)
variant("notice_strict.xlsx", strict)
variant("notice_200.xlsx", padded(200))
variant("notice_199.xlsx", padded(199))
`;
// What Excel checks when it opens a package, read from the XML (and openpyxl, unless "structure" is asked): every
// content type names a part; every workbook relationship names a part and every worksheet one has a content type; no
// relationships part without its part; unique relationship ids, sheetIds and tab names (ignoring case); each workbook
// view opens on a visible tab; defined names local to a tab that exists; workbook.xml and worksheet children in schema
// order. Also: the tabs (part, selected, tab colour), the open tab, the defined names, the content types, the last
// tab's column A and which of `needles` any part still holds.
const CHECK_NOTICE = String.raw`
import sys, json, re, zipfile, posixpath
import xml.etree.ElementTree as ET
path, needles, mode = sys.argv[1], json.loads(sys.argv[2]), sys.argv[3]
z = zipfile.ZipFile(path)
names = z.namelist()
have = {n.lower() for n in names}
local = lambda e: e.tag.rsplit("}", 1)[-1]
attrs = lambda e: {k.rsplit("}", 1)[-1]: v for k, v in e.attrib.items()}
problems = []
over = {attrs(o)["PartName"].lstrip("/").lower(): attrs(o)["ContentType"]
        for o in ET.fromstring(z.read("[Content_Types].xml")) if local(o) == "Override"}
problems += [f"a content type for a missing part {p}" for p in over if p not in have]
rels = [attrs(r) for r in ET.fromstring(z.read("xl/_rels/workbook.xml.rels")) if local(r) == "Relationship"]
if len({r["Id"] for r in rels}) != len(rels):
    problems.append("relationship ids repeat")
part = lambda t: t.lstrip("/") if t.startswith("/") else posixpath.normpath("xl/" + t)
for r in rels:
    if r.get("TargetMode") == "External":
        continue
    if part(r["Target"]).lower() not in have:
        problems.append(f"{r['Id']} names a missing part")
    if r["Type"].endswith("/worksheet") and part(r["Target"]).lower() not in over:
        problems.append(f"{r['Id']}: its worksheet has no content type")
for n in names:
    m = re.match(r"(.*)_rels/(.+)\.rels$", n)
    if m and (m.group(1) + m.group(2)).lower() not in have:
        problems.append(f"{n} belongs to no part")
wb = ET.fromstring(z.read("xl/workbook.xml"))
ORDER = ["fileVersion", "fileSharing", "workbookPr", "workbookProtection", "bookViews", "sheets", "functionGroups",
         "externalReferences", "definedNames", "calcPr", "oleSize", "customWorkbookViews", "pivotCaches", "smartTagPr",
         "smartTagTypes", "webPublishing", "fileRecoveryPr", "webPublishObjects", "extLst"]
kids = [local(k) for k in wb if local(k) in ORDER]
if kids != sorted(kids, key=ORDER.index) or len(kids) != len(set(kids)):
    problems.append(f"workbook.xml children out of order: {kids}")
WS = ["sheetPr", "dimension", "sheetViews", "sheetFormatPr", "cols", "sheetData", "sheetCalcPr", "sheetProtection",
      "protectedRanges", "scenarios", "autoFilter", "sortState", "dataConsolidate", "customSheetViews", "mergeCells",
      "phoneticPr", "conditionalFormatting", "dataValidations", "hyperlinks", "printOptions", "pageMargins", "pageSetup",
      "headerFooter", "rowBreaks", "colBreaks", "customProperties", "cellWatches", "ignoredErrors", "smartTags", "drawing",
      "legacyDrawing", "legacyDrawingHF", "drawingHF", "picture", "oleObjects", "controls", "webPublishItems",
      "tableParts", "extLst"]
sheets = []
for sh in next(k for k in wb if local(k) == "sheets"):
    a = attrs(sh)
    rel = next((r for r in rels if r["Id"] == a.get("id")), None)
    p = part(rel["Target"]) if rel else None
    xml = z.read(p).decode("utf8") if p and p in names else ""
    if xml:
        order = [local(k) for k in ET.fromstring(xml) if local(k) in WS]
        if order != sorted(order, key=WS.index):
            problems.append(f"{a['name']}: worksheet children out of order: {order}")
    color = re.search(r'<(?:\w+:)?tabColor\b[^>]*\brgb="([^"]+)"', xml)
    sheets.append({"name": a["name"], "sheetId": a["sheetId"], "state": a.get("state", "visible"), "part": p,
                   "selected": bool(re.search(r'<(?:\w+:)?sheetView\b[^>]*\btabSelected="(?:1|true)"', xml)),
                   "tabColor": color.group(1) if color else None})
if len({s["name"].casefold() for s in sheets}) != len(sheets):
    problems.append("tab names repeat")
if len({s["sheetId"] for s in sheets}) != len(sheets):
    problems.append("sheetIds repeat")
views = [attrs(v) for k in wb if local(k) == "bookViews" for v in k if local(v) == "workbookView"]
if not views:
    problems.append("no workbook view")
for v in views:
    t = int(v.get("activeTab", 0))
    if not 0 <= t < len(sheets) or sheets[t]["state"] != "visible":
        problems.append(f"activeTab {t} is not a visible tab")
    if not 0 <= int(v.get("firstSheet", 0)) < len(sheets):
        problems.append("firstSheet out of range")
defined = [{"name": attrs(d)["name"], "local": attrs(d).get("localSheetId"), "text": d.text}
           for k in wb if local(k) == "definedNames" for d in k]
for d in defined:
    if d["local"] is not None and not 0 <= int(d["local"]) < len(sheets):
        problems.append(f"localSheetId {d['local']} has no tab")
blob = "".join(z.read(n).decode("utf8", "replace") for n in names if n.endswith((".xml", ".rels")))
out = {"problems": problems, "sheets": sheets, "active": int(views[0].get("activeTab", 0)) if views else None,
       "firstSheet": int(views[0].get("firstSheet", 0)) if views else None, "defined": defined, "types": over,
       "names": names, "found": [s for s in needles if s in blob]}
if mode != "structure":
    import openpyxl
    book = openpyxl.load_workbook(path)
    last = book.worksheets[-1]
    out["openpyxlActive"] = book.active.title
    out["a1"] = {ws.title: ws["A1"].value for ws in book.worksheets}
    out["column"] = [last.cell(r, 1).value for r in range(1, last.max_row + 1)]
print(json.dumps(out))
`;
const DIFF_PARTS = String.raw`
import sys, json, zipfile
a, b = zipfile.ZipFile(sys.argv[1]), zipfile.ZipFile(sys.argv[2])
an, bn = a.namelist(), b.namelist()
print(json.dumps({"names": an == bn, "gone": [n for n in an if n not in bn], "new": [n for n in bn if n not in an],
                  "changed": sorted(n for n in an if n in bn and a.read(n) != b.read(n))}))
`;
// a marked workbook with its notice moved to the second place, a print area local to it, a name local to Notes (the
// last tab), the first tab shown being Notes, and the open (and only selected) tab the notice or, with "notes", Notes
const MOVE_NOTICE = String.raw`
import sys, re, zipfile
src, out, opened = sys.argv[1], sys.argv[2], sys.argv[3]
with zipfile.ZipFile(src) as z:
    parts = {n: z.read(n) for n in z.namelist()}
wb = parts["xl/workbook.xml"].decode()
tabs = re.findall(r"<sheet [^>]*?/>", wb)
wb = wb.replace(tabs[-1], "").replace(tabs[0], tabs[0] + tabs[-1])
names = ('<definedNames><definedName name="Everywhere">Students!$A$1</definedName>'
         '<definedName name="_xlnm.Print_Area" localSheetId="1">\'Notice\'!$A$1:$A$3</definedName>'
         '<definedName name="_xlnm.Print_Area" localSheetId="2">\'Students\'!$A$1:$B$2</definedName>'
         '<definedName name="LocalNote" localSheetId="3">Notes!$B$2</definedName></definedNames>')
wb = re.sub(r"<definedNames>.*?</definedNames>", lambda m: names, wb)
wb = re.sub(r'activeTab="\d+"', 'activeTab="%d"' % (1 if opened == "notice" else 3), wb)
wb = re.sub(r'firstSheet="\d+"', 'firstSheet="3"', wb)
parts["xl/workbook.xml"] = wb.encode()
if opened == "notes":
    notice = next(n for n, b in parts.items() if b'tabColor rgb="FFC00000"' in b)
    parts[notice] = parts[notice].replace(b' tabSelected="1"', b"")
    parts["xl/worksheets/sheet3.xml"] = parts["xl/worksheets/sheet3.xml"].replace(b'tabSelected="0"', b'tabSelected="1"')
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for n, b in parts.items():
        z.writestr(n, b)
`;
py(MAKE_NOTICE, dir);
const NOTICE = { name: "TEST DATA · DRAFT", title: "TEST DATA · DRAFT · Run #1 v1", lines: ["This is a draft, not the final school master.", "a & b <c>"] };
const isMark = (a1) => /^(?:TEST DATA · )?DRAFT · Run #\d+ v\d+$/.test(a1);
const noticeCheck = (path, needles = [], mode = "full") => JSON.parse(py(CHECK_NOTICE, path, JSON.stringify(needles), mode));
const diffParts = (a, b) => JSON.parse(py(DIFF_PARTS, a, b));
const selected = (r) => r.sheets.filter((s) => s.selected).map((s) => s.name);
/** Opens `src` on Students, sets the notice (null: only removes one), writes `out`; returns setNoticeSheet's answer. */
async function withNotice(src, out, notice = NOTICE) {
  const book = await openXlsx(bytes(src), "Students");
  const r = await book.setNoticeSheet(notice, isMark);
  writeFileSync(out, await book.write());
  return r;
}
const SOFFICE = [process.env.SOFFICE, "/usr/bin/soffice", "/usr/local/bin/soffice", "/opt/libreoffice/program/soffice"].find((p) => p && existsSync(p));
/** LibreOffice's own .xlsx save of `path` (a private profile, so a running office is never touched). */
function viaLibreOffice(path) {
  const out = mkdtempSync(join(dir, "lo-"));
  execFileSync(SOFFICE, [`-env:UserInstallation=file://${join(dir, "lo-profile")}`, "--headless", "--convert-to", "xlsx", "--outdir", out, path], { timeout: 180_000, stdio: "ignore" });
  const converted = join(out, basename(path).replace(/\.xls[xm]$/i, ".xlsx"));
  assert.ok(existsSync(converted), "LibreOffice wrote its copy");
  return converted;
}

test("8.2: setNoticeSheet adds a last tab the workbook opens on, the only one selected; only the package parts it needs change", async () => {
  const src = join(dir, "notice_base.xlsx");
  const out = join(dir, "notice_marked.xlsx");
  assert.deepEqual(await withNotice(src, out), { added: "TEST DATA · DRAFT", skipped: null });
  const base = noticeCheck(src);
  const r = noticeCheck(out);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.sheets.map((s) => s.name), ["courses", "Students", "Notes", "TEST DATA · DRAFT"]);
  assert.equal(r.active, 3, "every workbook view opens on it");
  assert.equal(r.openpyxlActive, "TEST DATA · DRAFT");
  assert.deepEqual(selected(r), ["TEST DATA · DRAFT"], "the template's selected tab is not selected too (Excel's grouped mode)");
  const tab = r.sheets[3];
  assert.deepEqual([tab.part, tab.sheetId, tab.state, tab.tabColor], ["xl/worksheets/sheet4.xml", "4", "visible", xlsx.NOTICE_RGB]);
  assert.deepEqual(r.column, [NOTICE.title, ...NOTICE.lines], "the title in A1, one line per row below");
  assert.equal(r.types["xl/worksheets/sheet4.xml"], r.types["xl/worksheets/sheet2.xml"], "the Students sheet's content type");
  assert.deepEqual(r.defined, base.defined, "appended last, so no localSheetId moves");
  const files = await unzipNamedFiles(bytes(out));
  const part = new TextDecoder().decode(files.find((f) => f.name === "xl/worksheets/sheet4.xml").data);
  assert.match(part, /<c r="A1" t="inlineStr"><is><r><rPr><b\/><sz val="20"\/><color rgb="FFC00000"\/><\/rPr><t>TEST DATA · DRAFT · Run #1 v1<\/t><\/r><\/is><\/c>/, "a bold 20 pt red run: no style added");
  assert.match(part, /<t>a &amp; b &lt;c&gt;<\/t>/);
  const rels = new TextDecoder().decode(files.find((f) => f.name === "xl/_rels/workbook.xml.rels").data);
  assert.match(rels, /<Relationship Id="rId6" Type="http:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006\/relationships\/worksheet" Target="worksheets\/sheet4\.xml"\/><\/Relationships>$/);
  const d = diffParts(src, out);
  assert.deepEqual([d.gone, d.new], [[], ["xl/worksheets/sheet4.xml"]]);
  assert.deepEqual(d.changed, ["[Content_Types].xml", "xl/_rels/workbook.xml.rels", "xl/workbook.xml", "xl/worksheets/sheet1.xml"],
    "courses loses tabSelected; styles, shared strings, docProps/app.xml and the other sheets stay byte for byte");

  // a later write (the FINAL from this download) finds the tab by its A1 and takes it off
  const fin = join(dir, "notice_removed.xlsx");
  assert.deepEqual(await withNotice(out, fin, null), { added: null, skipped: null });
  const f = noticeCheck(fin, [NOTICE.title, "a &amp; b"]);
  assert.deepEqual(f.problems, []);
  assert.deepEqual(f.sheets.map((s) => s.name), ["courses", "Students", "Notes"]);
  assert.equal(f.active, 1, "the open tab went, so the workbook opens on Students");
  assert.deepEqual(selected(f), ["Students"]);
  assert.deepEqual(f.found, [], "nothing of the notice is left");
  assert.deepEqual(f.defined, base.defined);
  const back = diffParts(src, fin);
  assert.ok(back.names, "the template's parts, in its order");
  assert.deepEqual(back.changed, ["xl/workbook.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"], "only the open and selected tab differ from the template");
});

test("8.2: an openpyxl re-save of a marked workbook (parts renamed, shared strings) loses the tab on the next write; a new draft has exactly one", async () => {
  const out = join(dir, "notice_renamed_marked.xlsx");
  await withNotice(join(dir, "notice_renamed.xlsx"), out);
  const r = noticeCheck(out);
  assert.deepEqual(r.problems, []);
  assert.equal(r.sheets[3].part, "xl/worksheets/sheet1.xml", "the smallest free name beside sheet5, sheet9 and sheet7");
  const resaved = join(dir, "notice_resaved.xlsx");
  py("import sys, openpyxl; openpyxl.load_workbook(sys.argv[1]).save(sys.argv[2])", out, resaved);
  const s = noticeCheck(resaved, [NOTICE.title, NOTICE.lines[0]]);
  assert.equal(s.sheets[3].part, "xl/worksheets/sheet4.xml", "openpyxl renamed the parts");
  assert.deepEqual(s.found, [NOTICE.title, NOTICE.lines[0]], "and moved the text to xl/sharedStrings.xml");
  assert.equal(s.openpyxlActive, "TEST DATA · DRAFT");

  const fin = join(dir, "notice_resaved_removed.xlsx");
  await withNotice(resaved, fin, null);
  const f = noticeCheck(fin, [NOTICE.title, NOTICE.lines[0], "test0001"]);
  assert.deepEqual(f.problems, []);
  assert.deepEqual(f.sheets.map((t) => t.name), ["courses", "Students", "Notes"]);
  assert.deepEqual([f.active, selected(f)], [1, ["Students"]]);
  assert.deepEqual(f.found, ["test0001"], "the notice's shared strings are blanked; the ones the other tabs use stay");
  assert.deepEqual(f.a1, { courses: "Course", Students: "Andrew ID", Notes: "Andrew ID" });

  const redraft = join(dir, "notice_resaved_redraft.xlsx");
  const next = { ...NOTICE, title: "TEST DATA · DRAFT · Run #2 v1" };
  assert.deepEqual(await withNotice(resaved, redraft, next), { added: "TEST DATA · DRAFT", skipped: null }, "the old tab went first, so the name is free");
  const g = noticeCheck(redraft, [NOTICE.title]);
  assert.deepEqual(g.problems, []);
  assert.deepEqual(g.sheets.map((t) => t.name), ["courses", "Students", "Notes", "TEST DATA · DRAFT"]);
  assert.deepEqual([g.column[0], g.found, g.active, selected(g)], [next.title, [], 3, ["TEST DATA · DRAFT"]]);
});

test("8.2: a tab is found by its A1, never by its name: an office tab named Draft stays, and the new name never clashes", async () => {
  const src = join(dir, "notice_office.xlsx");
  const out = join(dir, "notice_office_marked.xlsx");
  assert.deepEqual(await withNotice(src, out, { ...NOTICE, name: "DRAFT" }), { added: "DRAFT (2)", skipped: null }, "Excel compares tab names ignoring case");
  const r = noticeCheck(out);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.sheets.map((s) => s.name), ["courses", "Students", "Notes", "Draft", "SYNTHETIC DEMO DATA · TEST RUN", "DRAFT (2)"]);
  const fin = join(dir, "notice_office_removed.xlsx");
  await withNotice(out, fin, null);
  const f = noticeCheck(fin);
  assert.deepEqual(f.problems, []);
  assert.deepEqual(f.sheets.map((s) => s.name), ["courses", "Students", "Notes", "Draft", "SYNTHETIC DEMO DATA · TEST RUN"]);
  assert.equal(f.a1.Draft, "Office notes");
  // a 30-character name that clashes is shortened to fit " (2)" in 31; Excel's forbidden characters become "-"
  const long = join(dir, "notice_office_long.xlsx");
  assert.equal((await withNotice(src, long, { ...NOTICE, name: "SYNTHETIC DEMO DATA · TEST RUN" })).added, "SYNTHETIC DEMO DATA · TEST (2)");
  assert.deepEqual(noticeCheck(long).problems, []);
  const odd = join(dir, "notice_office_odd.xlsx");
  assert.equal((await withNotice(src, odd, { ...NOTICE, name: "'a/b:c*d?[e]'" })).added, "a-b-c-d--e-");
});

test("8.2: removing a tab that is not last drops its local names, moves later ones down, and moves the open and first tabs", async () => {
  const marked = join(dir, "notice_marked_for_move.xlsx");
  await withNotice(join(dir, "notice_base.xlsx"), marked, { ...NOTICE, name: "Notice" });
  for (const opened of ["notice", "notes"]) {
    const moved = join(dir, `notice_moved_${opened}.xlsx`);
    py(MOVE_NOTICE, marked, moved, opened);
    const m = noticeCheck(moved);
    assert.deepEqual(m.problems, []);
    assert.deepEqual(m.sheets.map((s) => s.name), ["courses", "Notice", "Students", "Notes"]);
    const fin = join(dir, `notice_moved_${opened}_removed.xlsx`);
    await withNotice(moved, fin, null);
    const f = noticeCheck(fin);
    assert.deepEqual(f.problems, []);
    assert.deepEqual(f.sheets.map((s) => s.name), ["courses", "Students", "Notes"]);
    assert.deepEqual(f.defined.map((d) => [d.name, d.local]), [["Everywhere", null], ["_xlnm.Print_Area", "1"], ["LocalNote", "2"]], `${opened}: the notice's print area went, the others follow their tab`);
    assert.equal(f.firstSheet, 2, "the first tab shown is still Notes");
    if (opened === "notice") assert.deepEqual([f.active, selected(f)], [1, ["Students"]], "the open tab went: Students");
    else assert.deepEqual([f.active, selected(f)], [2, ["Notes"]], "Notes stays open and selected");
  }
});

// a marked workbook whose notice tab (as if the office drew on it) uses a drawing with its own image, an image Notes uses
// too, and a web link
const NOTICE_WITH_PARTS = String.raw`
import sys, zipfile
src, out = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(src) as z:
    parts = {n: z.read(n) for n in z.namelist()}
notice = next(n for n, b in parts.items() if b'tabColor rgb="FFC00000"' in b)
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/"
rels = lambda *xs: ('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + "".join(xs) + "</Relationships>").encode()
rel = lambda i, t, target, ext="": f'<Relationship Id="rId{i}" Type="{R}{t}" Target="{target}"{ext}/>'
parts[notice.replace("worksheets/", "worksheets/_rels/") + ".rels"] = rels(
    rel(1, "drawing", "../drawings/drawing1.xml"), rel(2, "image", "/xl/media/shared.png"),
    rel(3, "hyperlink", "https://example.edu/", ' TargetMode="External"'))
parts["xl/drawings/drawing1.xml"] = b'<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"/>'
parts["xl/drawings/_rels/drawing1.xml.rels"] = rels(rel(1, "image", "../media/only.png"))
parts["xl/media/only.png"] = b"only"
parts["xl/media/shared.png"] = b"shared"
parts["xl/worksheets/_rels/sheet3.xml.rels"] = rels(rel(1, "image", "../media/shared.png"))
types = parts["[Content_Types].xml"].decode()
types = types.replace("</Types>", '<Default Extension="png" ContentType="image/png"/><Override PartName="/xl/drawings/drawing1.xml" '
                      'ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/></Types>')
parts["[Content_Types].xml"] = types.encode()
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for n, b in parts.items():
        z.writestr(n, b)
`;

test("8.2: a removed tab takes the parts only it used (a drawing and its image) and leaves a part another tab uses", async () => {
  const marked = join(dir, "notice_marked_for_parts.xlsx");
  await withNotice(join(dir, "notice_base.xlsx"), marked);
  const drawn = join(dir, "notice_drawn.xlsx");
  py(NOTICE_WITH_PARTS, marked, drawn);
  assert.deepEqual(noticeCheck(drawn, [], "structure").problems, []);
  const fin = join(dir, "notice_drawn_removed.xlsx");
  await withNotice(drawn, fin, null);
  const f = noticeCheck(fin, ["drawing1.xml"], "structure");
  assert.deepEqual(f.problems, []);
  assert.deepEqual(f.sheets.map((s) => s.name), ["courses", "Students", "Notes"]);
  assert.deepEqual(f.found, [], "no content type or relationship names the drawing any more");
  const d = diffParts(drawn, fin);
  assert.deepEqual(d.gone.sort(), [
    "xl/drawings/_rels/drawing1.xml.rels",
    "xl/drawings/drawing1.xml",
    "xl/media/only.png",
    "xl/worksheets/_rels/sheet4.xml.rels",
    "xl/worksheets/sheet4.xml",
  ]);
  assert.ok(f.names.includes("xl/media/shared.png") && f.names.includes("xl/worksheets/_rels/sheet3.xml.rels"), "Notes still uses the shared image");
});

test("8.2: a macro-enabled workbook stays macro-enabled; a Strict one gets Strict URIs; the edited sheet is never taken for a notice", async () => {
  const out = join(dir, "notice_macro_marked.xlsm");
  const book = await openXlsx(bytes(join(dir, "notice_macro.xlsm")), "Students");
  assert.equal(book.macroEnabled, true);
  await book.setNoticeSheet(NOTICE, isMark);
  writeFileSync(out, await book.write());
  const r = noticeCheck(out);
  assert.deepEqual(r.problems, []);
  assert.equal(r.types["xl/workbook.xml"], "application/vnd.ms-excel.sheet.macroEnabled.main+xml", "the workbook part's type is left alone");
  assert.equal(r.types["xl/worksheets/sheet4.xml"], "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml");
  assert.equal((await openXlsx(bytes(out), "Students")).macroEnabled, true);

  const strict = join(dir, "notice_strict_marked.xlsx");
  await withNotice(join(dir, "notice_strict.xlsx"), strict);
  assert.deepEqual(noticeCheck(strict, [], "structure").problems, []);
  const files = await unzipNamedFiles(bytes(strict));
  const text = (name) => new TextDecoder().decode(files.find((f) => f.name === name).data);
  assert.match(text("xl/_rels/workbook.xml.rels"), /Type="http:\/\/purl\.oclc\.org\/ooxml\/officeDocument\/relationships\/worksheet" Target="worksheets\/sheet4\.xml"/);
  assert.match(text("xl/worksheets/sheet4.xml"), /<worksheet xmlns="http:\/\/purl\.oclc\.org\/ooxml\/spreadsheetml\/main">/);

  // opened on the notice tab itself, nothing is removed even though its A1 says it is one
  const self = await openXlsx(bytes(join(dir, "notice_marked.xlsx")), "TEST DATA · DRAFT");
  assert.deepEqual(await self.setNoticeSheet(null, isMark), { added: null, skipped: null });
});

test("8.2: no tab past 200 parts (the description is still written); no notice to remove keeps the bytes; once per workbook", async () => {
  const full = await openXlsx(bytes(join(dir, "notice_200.xlsx")), "Students");
  full.setDocDescription("TEST DATA · DRAFT · Run #1 v1");
  assert.deepEqual(await full.setNoticeSheet(NOTICE, isMark), { added: null, skipped: xlsx.NOTICE_TOO_MANY_PARTS });
  assert.match(xlsx.NOTICE_TOO_MANY_PARTS, /^This workbook has too many parts to add a tab \(200 at most\), so the mark tab was not added\.$/);
  const out = await full.write();
  const files = await unzipNamedFiles(out);
  assert.equal(files.length, 200, "still a workbook this app reads back");
  assert.ok(!files.some((f) => f.name === "xl/worksheets/sheet4.xml"));
  assert.match(new TextDecoder().decode(files.find((f) => f.name === "docProps/core.xml").data), /<dc:description>TEST DATA · DRAFT · Run #1 v1<\/dc:description>/);
  const fits = await openXlsx(bytes(join(dir, "notice_199.xlsx")), "Students");
  assert.equal((await fits.setNoticeSheet(NOTICE, isMark)).added, NOTICE.name, "one part fewer: it fits");
  assert.equal((await unzipNamedFiles(await fits.write())).length, 200);
  // a package without [Content_Types].xml (not one Excel would open) gets no tab and says why
  const typeless = (await unzipNamedFiles(bytes(join(dir, "notice_base.xlsx")))).filter((f) => f.name !== "[Content_Types].xml");
  const noTypes = await openXlsx(await xlsx.writeZipOfFiles(typeless), "Students");
  assert.deepEqual(await noTypes.setNoticeSheet(NOTICE, isMark), { added: null, skipped: xlsx.NOTICE_NO_PART_LIST });

  for (const name of ["notice_base.xlsx", "in.xlsx"]) {
    const input = bytes(join(dir, name));
    const book = await openXlsx(input, name === "in.xlsx" ? undefined : "Students");
    assert.deepEqual(await book.setNoticeSheet(null, isMark), { added: null, skipped: null });
    assert.equal(await book.write(), input, `${name}: no notice to remove, so the workbook is returned as is`);
    await assert.rejects(book.setNoticeSheet(null, isMark), /once per opened workbook/);
  }
});

test("8.2: withTabSelected, withoutTabSelected and noticeSheetXml on the XML alone", () => {
  const one = '<worksheet><sheetViews><sheetView tabSelected="1" workbookViewId="0"><selection/></sheetView></sheetViews></worksheet>';
  assert.equal(xlsx.withoutTabSelected(one), '<worksheet><sheetViews><sheetView workbookViewId="0"><selection/></sheetView></sheetViews></worksheet>');
  const off = '<worksheet><sheetViews><sheetView tabSelected="0" workbookViewId="0"/></sheetViews></worksheet>';
  assert.equal(xlsx.withoutTabSelected(off), off, "nothing selected: unchanged");
  assert.equal(xlsx.withTabSelected(off), '<worksheet><sheetViews><sheetView tabSelected="1" workbookViewId="0"/></sheetViews></worksheet>');
  assert.equal(xlsx.withTabSelected(one), one);
  assert.equal(
    xlsx.withTabSelected('<x:worksheet><x:sheetPr/><x:dimension ref="A1"/><x:sheetFormatPr/><x:sheetData/></x:worksheet>'),
    '<x:worksheet><x:sheetPr/><x:dimension ref="A1"/><x:sheetViews><x:sheetView tabSelected="1" workbookViewId="0"/></x:sheetViews><x:sheetFormatPr/><x:sheetData/></x:worksheet>',
    "a part without sheetViews gets one in schema order",
  );
  const part = xlsx.noticeSheetXml("urn:main", { name: "n", title: "A & <B>", lines: ["one", "two"] });
  assert.match(part, /^<\?xml version="1\.0" encoding="UTF-8" standalone="yes"\?>\n<worksheet xmlns="urn:main"><sheetPr><tabColor rgb="FFC00000"\/><\/sheetPr><dimension ref="A1:A3"\/><sheetViews><sheetView tabSelected="1" workbookViewId="0"\/><\/sheetViews><cols>/);
  assert.match(part, /<t>A &amp; &lt;B&gt;<\/t>.*<row r="3"><c r="A3" t="inlineStr"><is><t>two<\/t><\/is><\/c><\/row><\/sheetData><\/worksheet>$/);
});

test("8.2: LibreOffice opens a marked workbook on the notice tab, and its own save loses the tab on the next write", { skip: SOFFICE ? false : "LibreOffice (soffice) is not installed" }, async () => {
  const out = join(dir, "notice_lo_marked.xlsx");
  await withNotice(join(dir, "notice_base.xlsx"), out);
  const lo = viaLibreOffice(out);
  const r = noticeCheck(lo, [NOTICE.title]);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.sheets.map((s) => s.name), ["courses", "Students", "Notes", "TEST DATA · DRAFT"]);
  assert.deepEqual([r.openpyxlActive, selected(r), r.sheets[3].tabColor], ["TEST DATA · DRAFT", ["TEST DATA · DRAFT"], "FFC00000"]);
  assert.deepEqual(r.column, [NOTICE.title, ...NOTICE.lines]);
  const fin = join(dir, "notice_lo_removed.xlsx");
  await withNotice(lo, fin, null);
  const f = noticeCheck(fin, [NOTICE.title]);
  assert.deepEqual(f.problems, []);
  assert.deepEqual(f.sheets.map((s) => s.name), ["courses", "Students", "Notes"]);
  assert.deepEqual([f.openpyxlActive, selected(f), f.found], ["Students", ["Students"], []]);
  assert.deepEqual(noticeCheck(viaLibreOffice(fin)).problems, [], "and LibreOffice reads the result");
});
