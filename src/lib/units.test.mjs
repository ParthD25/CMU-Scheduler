// node --test src/lib/units.test.mjs — round 9: one units formula, units + freed - target, in the browser (units.ts)
// and the engine (metrics.units_vs_target, run through Python on the same dataset), unit targets set in the app
// applied at a build (the same object when nothing changes), and the below-target count. Synthetic data.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { unitsVsTarget, isBelowTarget, studentUnits, belowTargetCount, hasUnitTargets, withUnitTargets } = await import("./units.ts");
const { camelKeys } = await import("./wire-keys.ts");

const python = existsSync(".venv/bin/python") ? ".venv/bin/python" : existsSync(".venv/Scripts/python.exe") ? ".venv/Scripts/python.exe" : "python3";
const mw = [{ days: "MW", start: 570, end: 650 }];
const tr = [{ days: "TR", start: 570, end: 650 }];
const sec = (course, section, units, meetings) => ({ course, section, title: "Synthetic", units, mini: "F", meetings, capacity: 0, enrolled: 0 });
// snake_case, as the engine takes it; the browser's copy is camelKeys of it
const wire = {
  v: 1,
  sections: [sec("90-701", "A", 12, mw), sec("90-702", "A", 12, tr), sec("90-702", "B", 9, mw), sec("90-703", "A", 6, tr)],
  students: [
    { andrew_id: "stu001", program: "P", name: "" },
    { andrew_id: "stu002", program: "P", name: "" },
    { andrew_id: "stu003", program: "P", name: "" },
    { andrew_id: "stu004", program: "Q", name: "" },
  ],
  programs: [
    { name: "P", core_courses: ["90-701", "90-702"], core_unit_target: 24, elective_units: 0, advisor_emails: "", director_emails: "" },
    { name: "Q", core_courses: ["90-703"], core_unit_target: 0, elective_units: 0, advisor_emails: "", director_emails: "" },
  ],
  exemptions: { stu002: ["90-702"], stu003: ["90-702"] },
};
const ds = camelKeys(wire);
const assignments = [
  ["stu001", "90-701", "90-701 A", false],
  ["stu002", "90-701", "90-701 A", false],
  ["stu004", "90-703", "90-703 A", false],
];

test("unitsVsTarget is units + freed - target, null without a target", () => {
  assert.equal(unitsVsTarget(36, 0, 48), -12);
  assert.equal(unitsVsTarget(36, 12, 48), 0);
  assert.equal(unitsVsTarget(36, 0, 0), null);
  assert.equal(unitsVsTarget(36, 0, null), null);
  assert.ok(isBelowTarget(-1) && !isBelowTarget(0) && !isBelowTarget(null));
});

test("the browser and the engine give every student the same units against the target", () => {
  const code = `import json, sys
from scheduler.metrics import student_report
from scheduler.webapi import dataset_from_json, schedule_from_json
body = json.load(sys.stdin)
ds = dataset_from_json(body["dataset"])
sch, _ = schedule_from_json(body["assignments"], [], ds)
rep = student_report(ds, sch)
print(json.dumps({r["andrew_id"]: (None if r["units_vs_target"] != r["units_vs_target"] or r["units_vs_target"] is None else int(r["units_vs_target"])) for r in rep.to_dict("records")}))`;
  const out = spawnSync(python, ["-c", code], { input: JSON.stringify({ dataset: wire, assignments }), encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  const engine = JSON.parse(out.stdout);
  const browser = Object.fromEntries(studentUnits(ds, assignments).map((r) => [r.andrewId, r.vsTarget]));
  assert.deepEqual(browser, engine);
  assert.deepEqual(browser, { stu001: -12, stu002: 0, stu003: -12, stu004: null });
});

test("below-target count, per program too, and whether any target is on file", () => {
  assert.equal(belowTargetCount(ds, assignments), 2);
  assert.equal(belowTargetCount(ds, assignments, ["Q"]), 0);
  assert.equal(belowTargetCount(ds, assignments, ["P"]), 2);
  assert.ok(hasUnitTargets(ds));
  assert.ok(!hasUnitTargets({ programs: ds.programs.map((p) => ({ ...p, coreUnitTarget: 0 })) }));
});

test("targets set in the app win over the file's; nothing to apply keeps the same object", () => {
  assert.equal(withUnitTargets(ds, undefined), ds);
  assert.equal(withUnitTargets(ds, {}), ds);
  assert.equal(withUnitTargets(ds, { P: 24 }), ds, "the same number: no change");
  assert.equal(withUnitTargets(ds, { P: 0, Q: 401, R: 12, S: 2.5 }), ds, "out of range, or a program not in the dataset: ignored");
  const set = withUnitTargets(ds, { P: 12, Q: 6 });
  assert.deepEqual(set.programs.map((p) => [p.name, p.coreUnitTarget]), [["P", 12], ["Q", 6]]);
  assert.equal(ds.programs[0].coreUnitTarget, 24, "the input is not changed");
  assert.equal(belowTargetCount(set, assignments), 0, "a target of 12: stu001 has 12, stu003 0 + 12 freed, stu004 6 of 6");
  assert.equal(belowTargetCount(withUnitTargets(ds, { Q: 12 }), assignments), 3, "stu004: 6 of 12");
});

test("Results' student rows (results/logic.ts localStudentRows) use the same formula", async () => {
  const { localStudentRows } = await import("../app/(app)/results/logic.ts");
  const rows = localStudentRows(ds, assignments, [], 600);
  assert.deepEqual(
    Object.fromEntries(rows.map((r) => [r.andrewId, r.unitsVsTarget])),
    Object.fromEntries(studentUnits(ds, assignments).map((r) => [r.andrewId, r.vsTarget])),
  );
});

test("review (2026-11-21): an exemption frees its units only when it waives the course, in both languages", async () => {
  // R and W share the cell (90-701; 90-702). R answered "Just the named course", W "All of them". stu005 (R) is moved
  // off 90-701 to 90-702 and stu006 (R) is left unplaced in the cell: the requirement is met by (or still owed) the
  // other course, so 90-701 frees nothing. stu007 (W) is waived: 12 freed. stu008 (R) picks 90-702 on the Master:
  // the pick decides, nothing freed. A target of 24: 90-703 (12) + one course of the cell.
  const wire2 = {
    v: 1,
    sections: [sec("90-701", "A", 12, mw), sec("90-702", "A", 12, tr), sec("90-703", "A", 12, [{ days: "F", start: 570, end: 650 }])],
    students: ["stu005", "stu006", "stu008"].map((a) => ({ andrew_id: a, program: "R", name: "" })).concat([{ andrew_id: "stu007", program: "W", name: "" }]),
    programs: ["R", "W"].map((name) => ({ name, core_courses: ["90-701", "90-702", "90-703"], core_unit_target: 24, elective_units: 0, advisor_emails: "", director_emails: "" })),
    exemptions: { stu005: ["90-701"], stu006: ["90-701"], stu007: ["90-701"], stu008: ["90-701"] },
    placements: { stu008: { "course_90-702": "90-702" } },
    placement_groups: [{ id: "cell", courses: ["90-701", "90-702"], programs: ["R", "W"] }],
    exempt_rules: { "R|90-701;90-702": "first_only", "W|90-701;90-702": "whole" },
  };
  const ds2 = camelKeys(wire2);
  const rows = [
    ["stu005", "90-702", "90-702 A", false], ["stu005", "90-703", "90-703 A", false],
    ["stu006", "90-703", "90-703 A", false],
    ["stu007", "90-703", "90-703 A", false],
    ["stu008", "90-702", "90-702 A", false], ["stu008", "90-703", "90-703 A", false],
  ];
  const code = `import json, sys
from scheduler.metrics import student_report
from scheduler.webapi import dataset_from_json, schedule_from_json
body = json.load(sys.stdin)
ds = dataset_from_json(body["dataset"])
sch, _ = schedule_from_json(body["assignments"], [], ds)
rep = student_report(ds, sch)
print(json.dumps({r["andrew_id"]: [int(r["freed_units_from_exemptions"]), int(r["units_vs_target"])] for r in rep.to_dict("records")}))`;
  const out = spawnSync(python, ["-c", code], { input: JSON.stringify({ dataset: wire2, assignments: rows }), encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  const engine = JSON.parse(out.stdout);
  const browser = Object.fromEntries(studentUnits(ds2, rows).map((r) => [r.andrewId, [r.freed, r.vsTarget]]));
  assert.deepEqual(browser, engine);
  assert.deepEqual(browser, { stu005: [0, 0], stu006: [0, -12], stu007: [12, 0], stu008: [0, 0] });
  assert.equal(belowTargetCount(ds2, rows), 1, "stu006 is short a course of the cell, not covered by the exemption");
  const { localStudentRows } = await import("../app/(app)/results/logic.ts");
  assert.deepEqual(
    Object.fromEntries(localStudentRows(ds2, rows, [], 600).map((r) => [r.andrewId, [r.freedUnitsFromExemptions, r.unitsVsTarget]])),
    browser,
  );
});
