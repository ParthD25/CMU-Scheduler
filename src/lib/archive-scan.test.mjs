import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (err) {
      if (/^\.\.?\//.test(spec)) return next(`${spec}.ts`, ctx);
      throw err;
    }
  },
});

const { filesForSchoolArchive } = await import("./archive-privacy.ts");
const { hashCsvAndrewIds } = await import("./archive-ids.ts");
const { privacyError, scanCsvText, scanTable } = await import("./archive-scan.ts");

test("filed artifacts with names or raw IDs fail the privacy scan", () => {
  const master = scanTable("Shared-inputs-master_sheet-20261018-002311.xlsx", ["Andrew ID", "Name"], [["zzstu001", "Erin"]], "master_sheet");
  assert.ok(master.some((h) => h.kind === "raw_workbook"));

  const rawStudents = scanCsvText("Shared-inputs-students.csv", "andrew_id,program\nzzstu001,MEIM\n");
  assert.ok(rawStudents.some((h) => h.kind === "raw_id"));
  assert.match(privacyError(rawStudents) ?? "", /original Andrew IDs/);

  const named = scanTable("students.csv", ["andrew_id", "name"], [["sabc1234", "Erin"]]);
  assert.ok(named.some((h) => h.kind === "name_column"));

  const hashed = scanCsvText("students.csv", "andrew_id,program\nsabc1234,MEIM\n");
  assert.deepEqual(hashed, []);
});

test("hashing a students CSV then scanning it is clean; the original Master is a school-archive job", async () => {
  const raw = "andrew_id,program\nzzstu002,MEIM\n";
  const { text } = await hashCsvAndrewIds(raw, async (id) => `s${id.length.toString(16).padStart(7, "0")}`);
  assert.ok(!text.includes("zzstu002"));
  assert.deepEqual(scanCsvText("students.csv", text), []);
  const master = new File(["x"], "Master_Sheet.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const students = new File([raw], "students.csv", { type: "text/csv" });
  const jobs = filesForSchoolArchive({ slots: { students }, raw: { master_sheet: master } });
  assert.deepEqual(jobs.map((j) => j.key), ["students", "master_sheet"]);
});
