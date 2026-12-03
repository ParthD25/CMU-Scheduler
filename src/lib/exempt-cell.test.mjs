// node --test src/lib/exempt-cell.test.mjs: the browser's exemptions cell reader reads every shared case as the
// engine's does (2026-11-20: one grammar, tests/fixtures/exemption_cell_vectors.json).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { EXEMPT_WORDS, HOLD_WORDS, isExemptCell, readCell } from "./exempt-cell.ts";

const VECTORS = JSON.parse(readFileSync(new URL("../../tests/fixtures/exemption_cell_vectors.json", import.meta.url), "utf8"));
const python = existsSync(".venv/bin/python") ? ".venv/bin/python" : existsSync(".venv/Scripts/python.exe") ? ".venv/Scripts/python.exe" : "python";

test("the exemption words and hold words are the engine's (scheduler/school_bundle.py)", () => {
  const py = readFileSync(new URL("../../scheduler/school_bundle.py", import.meta.url), "utf8");
  const m = /^EXEMPT_WORDS = \(([^)]*)\)/m.exec(py);
  assert.ok(m, "the engine's exemption words moved; update this test and exempt-cell.ts together");
  assert.deepEqual([...EXEMPT_WORDS].sort(), [...m[1].matchAll(/"([A-Z]+)"/g)].map((x) => x[1]).sort());
  const h = /^HOLD_WORDS = frozenset\(\{([^}]*)\}\)/m.exec(py);
  assert.ok(h, "the engine's hold words moved; update this test and exempt-cell.ts together");
  assert.deepEqual([...HOLD_WORDS].sort(), [...h[1].matchAll(/"([a-z]+)"/g)].map((x) => x[1]).sort());
});

test("readCell reads every shared case as written", () => {
  assert.ok(VECTORS.cases.length >= 30);
  for (const [value, course, sets, want] of VECTORS.cases) assert.deepEqual(readCell(value, course, sets), want, JSON.stringify(value));
});

test("the engine's read_exemption_cell reads every shared case the same way as readCell", () => {
  const code = `import json, sys
from scheduler.school_bundle import read_exemption_cell
cases = json.load(sys.stdin)
print(json.dumps([read_exemption_cell(v, c, s).__dict__ for v, c, s in cases]))`;
  const out = spawnSync(python, ["-c", code], {
    input: JSON.stringify(VECTORS.cases.map(([v, c, s]) => [v, c, s])), encoding: "utf8", env: { ...process.env, PYTHONUTF8: "1" },
  });
  assert.equal(out.status, 0, out.stderr);
  const engine = JSON.parse(out.stdout);
  assert.deepEqual(engine, VECTORS.cases.map(([v, c, s]) => readCell(v, c, s)));
});

test("exempt from a course is never a placement into it", () => {
  assert.equal(readCell("exempt from 90711", "90-711").kind, "exempt");
  assert.equal(readCell("exempt from 90711", null).kind, "exempt");
  assert.equal(readCell("exempt from 90-707", "90-711", [["90-707", "90-711", "90-777"]]).kind, "exempt");
  assert.equal(readCell("exempt from 90-707", "90-711").why, "other_course");
});

test("isExemptCell: any case, spaces trimmed; a section or other text is not an exemption", () => {
  for (const v of ["EXEMPT", "exempt", " Exempted ", "Waived", "WAIVER", "waiver "]) assert.ok(isExemptCell(v), v);
  for (const v of ["", "A", "95703 A", "Exemption", "Waive", "EXEMPT A", null, undefined]) assert.ok(!isExemptCell(v), String(v));
  // 2026-11-20: an exempt word with trailing words is an exemption; a hold word or a question mark is not
  for (const v of ["Exempt - passed exam", "Waived by advisor", "Exempt."]) assert.ok(isExemptCell(v), v);
  for (const v of ["Exempt pending exam", "Exempt?", "not exempt"]) assert.ok(!isExemptCell(v), v);
  // with its column's course: "exempt from 95-813" under 95-703 is a question, not an exemption
  assert.ok(!isExemptCell("exempt from 95-813", "95-703"));
  assert.ok(isExemptCell("exempt from 95-813", "95-703", [["95-703", "95-813"]]));
});
