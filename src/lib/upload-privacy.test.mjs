import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

registerHooks({ resolve(spec, ctx, next) {
  if (spec.startsWith("@/")) return next(new URL(`../${spec.slice(2)}.ts`, import.meta.url).href, ctx);
  try { return next(spec, ctx); } catch (e) {
    if (/^\.\.?\//.test(spec)) return next(`${spec}.ts`, ctx);
    throw e;
  }
} });
const { buildValidate, updateDraft } = await import("../app/(app)/upload/prepare.ts");
const { uploadedFiles, clearSession } = await import("./session.ts");
const { pseudonymizer } = await import("../app/(app)/upload/csv.ts");
const dir = mkdtempSync(join(tmpdir(), "upload-privacy-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const python = existsSync(".venv/bin/python") ? ".venv/bin/python" : existsSync(".venv/Scripts/python.exe") ? ".venv/Scripts/python.exe" : "python3";
const py = (code, ...args) => execFileSync(python, ["-c", code, ...args], { encoding: "utf8" });
py(`
import sys, datetime, openpyxl
from openpyxl.comments import Comment
from openpyxl.workbook.properties import CalcProperties
from openpyxl.utils.datetime import CALENDAR_MAC_1904
wb = openpyxl.Workbook()
ws = wb.active
ws.title = "Students"
ws.append(["Andrew ID", "Program", "Full Name", "Email", "Start", "Date", "Calculation", "student_id", "user_id"])
ws.append(["ab1", "BIDA", "Sensitive Student", "sensitive@example.edu", datetime.time(9,30), datetime.datetime(2026,10,11,9,30), "=SecretDefinedName", "Raw Alternate ID", "Raw User ID"])
ws["A2"].comment = Comment("Comment Secret", "Comment Author")
ws["A2"].hyperlink = "https://sensitive.example.edu/ab1"
ws["E2"].number_format = 'h:mm:ss "Format Secret"'
notes = wb.create_sheet("Hidden Personal Notes")
notes.append(["Sensitive Student", "ab1", "Hidden Secret"])
notes.sheet_state = "hidden"
wb.properties.creator = "Creator Secret"
wb.properties.description = "Description Secret"
assignments = wb.create_sheet("Assignments")
assignments.append(["andrew_id", "course", "section_key", "locked", "Full Name", "email", "student_id", "user_id"])
assignments.append(["ab1", "95-703", "95-703 A", True, "Sensitive Student", "sensitive@example.edu", "Raw Alternate ID", "Raw User ID"])
wb.save(sys.argv[1]+"/input.xlsx")
wb.epoch = CALENDAR_MAC_1904
wb.save(sys.argv[1]+"/mac.xlsx")
`, dir);
const file = (name = "input.xlsx") => new File([readFileSync(join(dir, name))], name);
const secret = "synthetic-term-secret-123";
const term = { id: "privacy-test", dataMode: "anonymized", programs: [] };
function inspect(data, name = "clean.xlsx") {
  const path = join(dir, name);
  writeFileSync(path, Buffer.from(data, "base64"));
  return JSON.parse(py(`
import sys, json, zipfile, openpyxl
from scheduler.ingest import read_table
with zipfile.ZipFile(sys.argv[1]) as z:
    blob=b"\\n".join(z.read(n) for n in z.namelist()).decode()
    parts=z.namelist()
w=openpyxl.load_workbook(sys.argv[1])
cell=lambda v: v.isoformat() if hasattr(v,"isoformat") else v
print(json.dumps({"parts":parts,"blob":blob,"sheets":w.sheetnames,"rows":[[cell(v) for v in r] for r in w.active.values],"engineRows":len(read_table(sys.argv[1],derive=False))}))
`, path));
}
const forbidden = ["Raw Alternate ID", "Raw User ID", "sensitive@example.edu", "Comment Secret", "Comment Author", "sensitive.example.edu", "Hidden Secret", "Creator Secret", "Description Secret", "Format Secret", "SecretDefinedName", ">ab1<"];
function clean(r) {
  assert.equal(r.parts.length, 6);
  assert.ok(!r.parts.some((p) => /comments|sharedStrings|vba|external|docProps/i.test(p)));
  for (const s of forbidden) assert.ok(!r.blob.includes(s), `unexpected ancillary value: ${s}`);
  assert.ok(!r.blob.includes("<f>"));
}

test("actual validate preparation removes PII and ancillary parts, preserving dates and 1904 epoch", async () => {
  for (const name of ["input.xlsx", "mac.xlsx"]) {
    clearSession();
    uploadedFiles.set("students", file(name));
    updateDraft({ termId: term.id, pseudonymize: true, secret });
    const { req } = await buildValidate(term);
    const r = inspect(req.files.students.data);
    clean(r);
    assert.deepEqual(r.sheets, ["Students"]); // round 8: the rebuilt one-sheet upload keeps the tab's own name
    assert.ok(r.rows[0].includes("Full Name") && r.rows[1].includes("Sensitive Student"));
    assert.equal(r.rows[1][0], await (await pseudonymizer(secret))("ab1"));
    assert.equal(r.rows[1][4], "09:30:00");
    assert.equal(r.rows[1][5], "2026-10-11T09:30:00");
    assert.equal(r.engineRows, 1);
  }
  clearSession();
});

test("an .xls never leaves the upload flow", async () => {
  const xls = new File(["legacy binary fixture"], "students.xls");
  uploadedFiles.set("students", xls);
  await assert.rejects(buildValidate(term), /save it as .xlsx or .csv/);
  clearSession();
});


test("alternate ID columns are removed from CSV uploads; duplicate headers fail closed", async () => {
  const csv = new File(["andrew_id,student_id,user_id,program\nab1,RAW_ALT,RAW_USER,BIDA\n"], "students.csv");
  clearSession();
  uploadedFiles.set("students", csv);
  updateDraft({ termId: term.id, pseudonymize: true, secret });
  const { req } = await buildValidate(term);
  for (const data of [req.files.students.data]) {
    const text = Buffer.from(data, "base64").toString();
    assert.ok(!/RAW_ALT|RAW_USER|ab1|student_id|user_id/.test(text));
    assert.ok(text.includes(await (await pseudonymizer(secret))("ab1")));
  }
  const duplicate = new File(["Andrew ID,andrew_id,program\nab1,raw,BIDA\n"], "duplicate.csv");
  uploadedFiles.set("students", duplicate);
  await assert.rejects(buildValidate(term), /Duplicate column headers/);
  clearSession();
});

test("school First/Last headers are kept without merging students with the same name", async () => {
  clearSession();
  const csv = new File(["Andrew ID,First,Last,program\ns0000001,Alex,Chen,BIDA\ns0000002,Alex,Chen,BIDA\ns0000003,Jordan,Chen,BIDA\n"], "school.csv");
  uploadedFiles.set("students", csv);
  updateDraft({ termId: term.id, pseudonymize: false, secret: "" });
  const { req } = await buildValidate(term);
  const clean = Buffer.from(req.files.students.data, "base64").toString();
  assert.equal(clean, "Andrew ID,First,Last,program\ns0000001,Alex,Chen,BIDA\ns0000002,Alex,Chen,BIDA\ns0000003,Jordan,Chen,BIDA\n");
  clearSession();
});
