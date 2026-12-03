// node --test src/lib/repeated-cell.test.mjs: round 5 (review, 2026-11-22). A dataset saved before the convert read a
// program's repeated either-or cell once holds a group for each listing, in opposite orders (tests/fixtures/
// repeated_cell_dataset.json: MSISPM lists (90-819; 95-888) and again (95-888; 90-819); MSPPM has its own
// (95-888; 90-819)). Each undecided group added its first course, so the build placed a student in both courses of
// one cell, and Mark final let it through once a person confirmed the second course. The program now reads such a
// cell once, as listed first (final-check.ts groupsFor, the twin of models.Dataset.groups_for), so every reader of a
// build dataset (the build dataset itself, Mark final, the exempt question, the alternatives an advisor may ask for)
// sees one requirement. tests/test_repeated_cell_dataset.py pins the same facts for Python. Synthetic ids only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { finalCheck, groupsFor, repeatedGroups, requirementsOf } = await import("./final-check.ts");
const { datasetForBuild } = await import("./build-choices.ts");
const { cellsNeedingExemptRule, earlierExemptAnswer, exemptRulesForBuild, multiCourseCells } = await import("./exempt-rule.ts");
const { alternativeCourses } = await import("./advisor-scope.ts");
const { camelKeys } = await import("./wire-keys.ts");

const stored = () => camelKeys(JSON.parse(readFileSync(new URL("../../tests/fixtures/repeated_cell_dataset.json", import.meta.url), "utf8")).dataset);
const NO_ROOMS = { roomCaps: [] };
const NO_CHOICES = { items: [], decisions: [], retired: [] };

test("a program reads a repeated cell once, as listed first; another program's own listing is never merged with it", () => {
  const ds = stored();
  assert.deepEqual(groupsFor(ds, "MSISPM").map((g) => g.id), ["choice_MSISPM_3"]);
  assert.deepEqual(groupsFor(ds, "MSPPM").map((g) => g.id), ["choice_MSPPM_9"]);
  assert.deepEqual(repeatedGroups(ds).map((r) => [r.program, r.first.id, r.again.id]), [["MSISPM", "choice_MSISPM_3", "choice_MSISPM_7"]]);
  // the groups stay as saved: their order and programs
  assert.deepEqual(ds.placementGroups.map((g) => [g.id, g.courses.join(";"), g.programs.join(",")]), [
    ["choice_MSISPM_3", "90-819;95-888", "MSISPM"],
    ["choice_MSISPM_7", "95-888;90-819", "MSISPM"],
    ["choice_MSPPM_9", "95-888;90-819", "MSPPM"],
  ]);
  // one requirement each: the first listing's order for MSISPM (its first course, 90-819), MSPPM's own
  assert.deepEqual(requirementsOf(ds, "s1", "MSISPM"), { definite: ["94-700"], groups: [{ courses: ["90-819", "95-888"], pick: "" }] });
  assert.deepEqual(requirementsOf(ds, "s3", "MSPPM"), { definite: ["94-700"], groups: [{ courses: ["95-888", "90-819"], pick: "" }] });
  // s2's pick is saved for the second listing only: it is not read (the build's warning names it)
  assert.deepEqual(requirementsOf(ds, "s2", "MSISPM").groups, [{ courses: ["90-819", "95-888"], pick: "" }]);
});

test("the build dataset reads it the same way, the exempt question asks for the first listing only, and Mark final flags a version that holds both", () => {
  const ds = stored();
  const built = datasetForBuild(ds, NO_ROOMS, undefined, NO_CHOICES, undefined, { "MSISPM|90-819;95-888": "first_only", "MSISPM|95-888;90-819": "whole" });
  assert.deepEqual(groupsFor(built, "MSISPM").map((g) => g.id), ["choice_MSISPM_3"]);
  // s4 is exempt from 90-819: one question, for the first listing's key, and none for the listing left out
  assert.deepEqual(cellsNeedingExemptRule(ds, ["MSISPM"], {}).map((c) => c.key), ["MSISPM|90-819;95-888"]);
  assert.deepEqual(cellsNeedingExemptRule(ds, ["MSISPM"], { "MSISPM|95-888;90-819": "whole" }).map((c) => c.key), ["MSISPM|90-819;95-888"]);
  assert.deepEqual(cellsNeedingExemptRule(ds, ["MSISPM"], { "MSISPM|90-819;95-888": "first_only" }), []);
  // an advisor may ask for the other course of the one requirement, as before
  assert.deepEqual(alternativeCourses(ds, ds.students[0], "90-819", []), ["90-819", "95-888"]);
  // what the build answers now (tests/test_repeated_cell_dataset.py): each MSISPM student in one course of the cell
  const now = [
    ["s1", "90-819", "90-819 A", false], ["s1", "94-700", "94-700 A", false],
    ["s2", "90-819", "90-819 A", false], ["s2", "94-700", "94-700 A", false],
    ["s3", "94-700", "94-700 A", false], ["s3", "95-888", "95-888 A", false],
    ["s4", "94-700", "94-700 A", false], ["s4", "95-888", "95-888 A", false],
  ];
  const check = finalCheck(ds, [], now, []);
  assert.equal(check.missing, 0);
  assert.deepEqual(check.secondAlternative, []);
  // the version the build answered before (both courses for s1 and s2): Mark final asks a person to confirm each
  const before = [...now, ["s1", "95-888", "95-888 A", false], ["s2", "95-888", "95-888 A", false]];
  assert.deepEqual(finalCheck(ds, [], before, []).secondAlternative.map((s) => s.key), ["s1|90-819+95-888", "s2|90-819+95-888"]);
});

test("the same set read once per program also when one listing is for every program; a set listed by two programs stays two", () => {
  const ds = stored();
  const all = { ...ds, placementGroups: [{ id: "any", courses: ["95-888", "90-819"], programs: [] }, ...ds.placementGroups] };
  assert.deepEqual(groupsFor(all, "MSISPM").map((g) => g.id), ["any"]);
  assert.deepEqual(groupsFor(all, "MSPPM").map((g) => g.id), ["any"]);
  assert.deepEqual(repeatedGroups(all).map((r) => [r.program, r.first.id, r.again.id]), [
    ["MSISPM", "any", "choice_MSISPM_3"], ["MSISPM", "any", "choice_MSISPM_7"], ["MSPPM", "any", "choice_MSPPM_9"],
  ]);
  const own = { ...ds, placementGroups: [ds.placementGroups[0], ds.placementGroups[2]] };
  assert.deepEqual(repeatedGroups(own), []);
  assert.deepEqual([groupsFor(own, "MSISPM").map((g) => g.id), groupsFor(own, "MSPPM").map((g) => g.id)], [["choice_MSISPM_3"], ["choice_MSPPM_9"]]);
});

test("an answer follows a repeated cell by course membership and requires clarification if older answers disagree", async () => {
  const ds = stored();
  delete ds.exemptRules;
  const key = "MSISPM|90-819;95-888";
  const older = "MSISPM|95-888;90-819";
  const saved = { [older]: "whole" };
  const out = await exemptRulesForBuild({
    term: { exemptRules: saved }, dataset: ds, programs: [],
    ask: async () => assert.fail("The saved answer should carry forward"),
    save: async () => assert.fail("Reusing an answer needs no new write"),
  });
  assert.deepEqual(out, { [key]: "whole" });

  const disagree = { ...saved, [key]: "first_only" };
  const conflicted = await exemptRulesForBuild({
    term: { exemptRules: disagree }, dataset: ds, programs: [],
    ask: async ({ cells }) => {
      assert.deepEqual(cells.map((c) => [c.key, c.conflicting]), [[key, true]]);
      return { [key]: "whole" };
    },
    save: async (answers) => assert.deepEqual(answers, { [key]: "whole" }),
  });
  assert.deepEqual(conflicted, { [key]: "whole" });
  await assert.rejects(exemptRulesForBuild({
    term: { exemptRules: disagree }, dataset: ds, programs: [], save: async () => assert.fail("No answer to save"),
  }), /conflicting saved exemption answers/);
  const cells = multiCourseCells(ds);
  assert.equal(earlierExemptAnswer(saved, cells.find((c) => c.program === "MSPPM"), cells), null);
});
