// node --test src/lib/either-or-parity.test.mjs: the either-or exempt rule (2026-11-20, the owner): final-check.ts
// groupState / fillOptions / exemptRuleKey / parseExemptRuleKey and exempt-rule.ts cellsNeedingExemptRule on the cases
// tests/test_exemption_edges.py reads too, so the two languages agree byte for byte. models.Dataset.group_state /
// fill_options / exempt_rule_questions and models.exempt_rule_key / parse_exempt_rule_key are the Python twins. The
// saved answer is per program AND cell (the key holds the cell's exact course list). Review (2026-11-22): and
// final-check.ts requirementsOf against models.Dataset.requirements (`requirements`): what Mark final counts as owed is
// what the build's last step lists when it ended with no course and no row (engine._list_unmet).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { groupState, fillOptions, exemptRuleKey, parseExemptRuleKey, requirementsOf } = await import("./final-check.ts");
const { cellsNeedingExemptRule } = await import("./exempt-rule.ts");
const { freedCourses } = await import("./units.ts");

const { cases, keyFormat, keyParse } = JSON.parse(readFileSync(new URL("../../tests/fixtures/either_or_vectors.json", import.meta.url), "utf8"));

const groupOf = (ds, id) => (ds.placementGroups ?? []).find((g) => g.id === id);
const programOf = (ds, aid) => ds.students.find((s) => s.andrewId === aid).program;

for (const c of cases) {
  test(`shared vector: ${c.name}`, () => {
    for (const [id, expected] of Object.entries(c.groups)) {
      assert.deepEqual(groupState(c.dataset, c.student, groupOf(c.dataset, id)), expected, id);
    }
    for (const [id, members] of Object.entries(c.fillOptions ?? {})) {
      assert.deepEqual(fillOptions(c.dataset, c.student, groupOf(c.dataset, id)), members, id);
    }
    for (const [id, key] of Object.entries(c.keys ?? {})) {
      assert.equal(exemptRuleKey(programOf(c.dataset, c.student), groupOf(c.dataset, id).courses), key, id);
    }
    if (c.asks) {
      const asks = cellsNeedingExemptRule(c.dataset, [], c.dataset.exemptRules ?? {}).map((x) => ({
        key: x.key,
        program: x.program,
        courses: x.courses,
        named: x.named.map((n) => [n.course, n.count]),
      }));
      assert.deepEqual(asks, c.asks);
    }
    // review (2026-11-21): the units an exemption frees (units.ts studentUnits), sorted as Python gives them
    if (c.freed) assert.deepEqual([...freedCourses(c.dataset, c.student, programOf(c.dataset, c.student))].sort(), c.freed);
    // review (2026-11-22): what the student must end up with, placed or listed (Python: Dataset.requirements)
    if (c.requirements) {
      const r = requirementsOf(c.dataset, c.student, programOf(c.dataset, c.student));
      assert.deepEqual({ definite: r.definite, cells: r.groups.map((g) => g.courses) }, c.requirements);
    }
  });
}

test("shared vector: the saved-answer key format (program|course;course, cell order)", () => {
  for (const k of keyFormat) {
    assert.equal(exemptRuleKey(k.program, k.courses), k.key);
    assert.deepEqual(parseExemptRuleKey(k.key), { program: k.program, courses: k.courses }, k.key);
  }
  for (const k of keyParse) assert.deepEqual(parseExemptRuleKey(k.key), k.parsed, k.key);
});

test("the vectors cover every rule", () => {
  const names = cases.map((c) => c.name).join(" ");
  for (const word of ["default", "whole", "first-only", "member pick", "fill by seats", "replacement", "two cells in one program", "changed cell asks again", "unchanged cell keeps its answer"]) {
    assert.ok(names.includes(word), word);
  }
});
