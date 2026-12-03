// node --test src/lib/run-programs.test.mjs — round 8.1 review (F6): the Dashboard's advisor workbook column says
// "Not in this run" for a program the files run placed nobody in (Export makes no file for it), whatever
// term.programsInScope holds.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

await import("./ts-resolve.mjs");
const { programsReadyToRun, engineProgramsArg } = await import("./build-schedule-defaults.ts");
const { programsWithPlacements } = await import("./run-programs.ts");
const dashboard = readFileSync(new URL("../app/(app)/page.tsx", import.meta.url), "utf8");

test("a program the build left out has no placed student, so it is not in the run", () => {
  // MAM has students but no core courses: Build schedules BIDA only, and Export writes no MAM workbook
  const dataset = {
    programs: [{ name: "BIDA", coreCourses: ["94-700"] }, { name: "MAM", coreCourses: [] }],
    students: [{ andrewId: "test0004", program: "BIDA" }, { andrewId: "test0005", program: "MAM" }, { andrewId: "test0006", program: "BIDA" }],
    sections: [],
  };
  const selected = programsReadyToRun(dataset, []); // an upload leaves programsInScope at []
  assert.deepEqual(engineProgramsArg(dataset.programs.map((p) => p.name), selected), ["BIDA"]);
  const assignments = [["test0004", "94-700", "94-700 A1", false], ["test0006", "94-700", "94-700 B1", true]];
  const placed = programsWithPlacements(dataset.students, assignments);
  assert.deepEqual([...placed], ["BIDA"]);
  assert.ok(!placed.has("MAM"));
  // a student who is not in the dataset counts for no program
  assert.deepEqual([...programsWithPlacements(dataset.students, [["test0099", "94-700", "94-700 A1", false]])], []);
});

test("the Dashboard's workbook column reads the files run's placements, not term.programsInScope", () => {
  assert.match(
    dashboard,
    /!run \? \(\s*<span className="faint">No run yet<\/span>\s*\) : notInRun\(p\) \? \(\s*<span className="faint">Not in this run<\/span>/,
  );
  assert.match(dashboard, /const notInRun = \(p: string\) => !!filesPlaced && !filesPlaced\.has\(p\);/);
  // the FINAL run's own placements while a newer draft is the head; the head version otherwise
  assert.match(dashboard, /const otherFilesRunId = filesRunId && filesRunId !== headRunId \? filesRunId : null;/);
  assert.match(dashboard, /programsWithPlacements\(data\.files\.students, data\.files\.assignments\)/);
  // PR 4a.1 review (minor 9): no room seat needed, so from the run's dataset as stored, even while the seats load
  assert.match(dashboard, /programsWithPlacements\(base\.students, head\.assignments\)/);
  assert.match(dashboard, /otherFilesRunId \? filesRunPlacements\(term\.id, otherFilesRunId, datasetId, datasetRead\) : Promise\.resolve\(null\)/);
  const column = /key: "workbook",[\s\S]*?\n {16}\},/.exec(dashboard);
  assert.ok(column, "the workbook column");
  assert.doesNotMatch(column[0], /inScope/);
});
