// node --test src/lib/program-use.test.mjs — which classes the programs use (the owner, 2026-11-20). The cases in
// tests/fixtures/program_use_vectors.json are read by tests/test_program_use.py too, so both languages agree.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { courseOf, isProgramCourse, isProgramSection, programCourses } = await import("./program-use.ts");

const { cases } = JSON.parse(readFileSync(new URL("../../tests/fixtures/program_use_vectors.json", import.meta.url), "utf8"));

for (const c of cases) {
  test(`shared vector: ${c.name}`, () => {
    const use = programCourses(c.dataset, c.rows);
    assert.deepEqual(use === null ? null : [...use].sort(), c.expect);
    for (const [key, expected] of Object.entries(c.sections)) assert.equal(isProgramSection(use, key), expected, key);
  });
}

test("the vectors cover every rule", () => {
  const names = cases.map((c) => c.name).join(" ");
  for (const word of ["cores", "either-or", "placement cell", "EXEMPT", "row of the term", "no programs"]) {
    assert.ok(names.includes(word), word);
  }
});

test("helpers: the course of a key, and null means every class", () => {
  assert.equal(courseOf("95-703 A"), "95-703");
  assert.equal(courseOf(""), "");
  assert.equal(isProgramCourse(null, "90-700"), true);
  assert.equal(isProgramCourse(new Set(["95-703"]), "90-700"), false);
  assert.equal(programCourses(null), null);
});
