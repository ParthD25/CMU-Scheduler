// node --test src/lib/below-target-figure.test.mjs — round 9: the "Below unit target" figure on Results and the
// Dashboard: units placed + units the student's exemptions free − the program's target (units.ts), with the targets
// set on Build for this term over the programs file's, shown only when some program has a target. Synthetic data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { belowTargetCount, hasUnitTargets, withUnitTargets, changedUnitTargets, changedTargetsLine } = await import("./units.ts");

const sec = (course, section, units) => ({ course, section, title: course, units, mini: "F", meetings: [], capacity: 40 });
const ds = {
  v: 1,
  sections: [sec("95-703", "A", 12), sec("95-891", "A", 12), sec("93-801", "A", 6)],
  students: [
    { andrewId: "zzunit01", name: "", program: "BIDA" },
    { andrewId: "zzunit02", name: "", program: "BIDA" },
    { andrewId: "zzunit03", name: "", program: "MAM" },
  ],
  programs: [
    { name: "BIDA", coreCourses: ["95-703", "95-891"], coreUnitTarget: 24, electiveUnits: 0, advisorEmails: "", directorEmails: "" },
    { name: "MAM", coreCourses: ["93-801"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" },
  ],
  exemptions: { zzunit02: ["95-891"] }, // 12 units freed
};
const a = [
  ["zzunit01", "95-703", "95-703 A", false], // 12 of 24: below
  ["zzunit02", "95-703", "95-703 A", false], // 12 + 12 freed = 24: at the target
  ["zzunit03", "93-801", "93-801 A", false], // MAM has no target in the file
];

test("below target: freed units count; no target, no figure; the term's targets win over the file's", () => {
  assert.equal(belowTargetCount(ds, a), 1);
  assert.ok(hasUnitTargets(ds));
  const noTargets = { ...ds, programs: ds.programs.map((p) => ({ ...p, coreUnitTarget: 0 })) };
  assert.ok(!hasUnitTargets(noTargets), "the figure is hidden");
  // set on Build: MAM 12 (zzunit03 has 6: below), BIDA 12 (both at or over)
  const withTerm = withUnitTargets(ds, { MAM: 12, BIDA: 12 });
  assert.equal(belowTargetCount(withTerm, a), 1);
  assert.equal(belowTargetCount(withTerm, a, ["BIDA"]), 0, "only the run's programs");
  assert.equal(withUnitTargets(ds, undefined), ds, "nothing set: the same dataset");
});

// Review round 9: Results and the Dashboard laid today's targets over the run's dataset, so they disagreed with the
// run's files and Final check, and a target cleared on Build stayed on the pages. They now count with the run's
// targets and say when the term's changed since the build.
test("changedUnitTargets: the run's programs whose target set for the term differs from the run's", () => {
  assert.deepEqual(changedUnitTargets(ds, undefined), []);
  assert.deepEqual(changedUnitTargets(ds, { BIDA: 24 }), [], "the run was built with it");
  assert.deepEqual(changedUnitTargets(ds, { MAM: 12, BIDA: 36 }), ["BIDA", "MAM"]);
  assert.deepEqual(changedUnitTargets(ds, { MAM: 12, BIDA: 36 }, ["BIDA"]), ["BIDA"], "only the run's programs");
  assert.deepEqual(changedUnitTargets(ds, { BIDA: 0, MAM: 999, GONE: 30 }), [], "values never stored, or no such program");
  assert.equal(changedTargetsLine(["BIDA", "MAM"]), "Unit targets changed since this run was built (BIDA, MAM): build again to count them");
});

test("Results and the Dashboard show the figure from units.ts with the run's targets", () => {
  const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
  const results = read("../app/(app)/results/page.tsx");
  const dashboard = read("../app/(app)/page.tsx");
  assert.doesNotMatch(results, /withUnitTargets/);
  assert.match(results, /belowTargetCount\(dataset, version\.assignments, run\.programs\)/);
  assert.match(results, /changedUnitTargets\(dataset, term\.unitTargets, run\.programs\)/);
  // PR 4a.1 review (minor 9): unit targets need no room seat, so they read the run's dataset as stored (`base`)
  assert.match(dashboard, /const unitDs = base && !head \? withUnitTargets\(base, term\.unitTargets\) : base;/, "the term's only before any run");
  assert.match(dashboard, /changedUnitTargets\(base, term\.unitTargets, run\?\.programs\)/);
  for (const src of [results, dashboard]) assert.match(src, /changedTargetsLine\(targetsChanged\)/);
  assert.match(dashboard, /belowTargetCount\(unitDs, head\.assignments, run\?\.programs\)/);
  for (const src of [results, dashboard]) assert.match(src, /label="Below unit target"/);
});
