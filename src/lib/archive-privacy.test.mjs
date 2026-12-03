import assert from "node:assert/strict";
import { test } from "node:test";
import { ARCHIVE_PRIVACY_LINE, filesForSchoolArchive } from "./archive-privacy.ts";

test("school archive files slot CSVs and the original Master sheet", () => {
  const students = new File(["andrew_id,program\nzzstu001,AIM\n"], "students.csv", { type: "text/csv" });
  const master = new File(["Name,Andrew ID\nErin,zzstu001\n"], "Master_Sheet.xlsx", {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const jobs = filesForSchoolArchive({
    slots: { students, exemptions: null, program_settings: new File(["program,core_unit_target\nAIM,48\n"], "program_settings.csv") }, // #112
    raw: { master_sheet: master, conflict_sheets: master },
  });
  assert.deepEqual(
    jobs.map((j) => j.key),
    ["students", "program_settings", "master_sheet", "conflict_sheets"],
  );
  assert.equal(jobs[0].file.name, "students.csv");
  assert.ok(jobs.some((j) => j.key === "master_sheet"));
  assert.match(ARCHIVE_PRIVACY_LINE, /as uploaded/i);
  assert.match(ARCHIVE_PRIVACY_LINE, /original Master/i);
  assert.ok(!/hashed IDs only/i.test(ARCHIVE_PRIVACY_LINE));
});
