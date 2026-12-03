import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { camelKeys, snakeKeys, camelOf } = await import("./wire-keys.ts");

test("field names change case on both legs; data keys are copied verbatim", () => {
  const wire = {
    placement_groups: [{ id: "ppm_stats", courses: ["90-707", "90-711"], programs: ["MSPPM"] }],
    placements: { s0000001: { ppm_stats: "90-707", da_hca_python: "EXEMPT" } },
    exemptions: { s0000001: ["95-703"] },
    counts: { students_by_program: { "MS-DA": 3, aim_16: 1 } },
    program_map: { mismbi_x: "MISM" },
    core_courses: ["90-707"],
  };
  const browser = camelKeys(wire);
  assert.equal(browser.placementGroups[0].id, "ppm_stats");
  assert.deepEqual(browser.placements.s0000001, { ppm_stats: "90-707", da_hca_python: "EXEMPT" }); // group ids as stored
  assert.deepEqual(browser.counts.studentsByProgram, { "MS-DA": 3, aim_16: 1 });
  assert.deepEqual(browser.programMap, { mismbi_x: "MISM" });
  assert.deepEqual(browser.coreCourses, ["90-707"]);
  assert.deepEqual(snakeKeys(browser), wire); // exact round trip
});

test("the camel form of a group id is known, for datasets stored before the fix", () => {
  assert.equal(camelOf("ppm_stats"), "ppmStats");
  assert.equal(camelOf("choice_MSPPM_4"), "choice_MSPPM_4"); // not lowercase: left alone, as before
});
