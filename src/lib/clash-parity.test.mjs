// node --test src/lib/clash-parity.test.mjs — 2026-11-05: ONE time-conflict rule in three places. final-check.ts
// `clash` (the server's gates, Review, Ask, the advisor routes, the Dashboard), results/logic.ts `clash` (Results,
// Review, Grid: type-only imports, its own copy) and the engine's models.Section.conflicts_with (run through Python:
// the engine, metrics.hard_conflicts, the move preview, the final check) must agree on every case here, and so must
// the Friday-overlap readers (fridayOverlap / friday_overlap_with). A regression in any one copy fails this file.
// The cases: Monday to Thursday and weekend overlaps clash; a Friday-only overlap never does; minis 1 / 2 / F (the full
// semester, never read as Friday); touching intervals; a TBA section (no meetings) never clashes; a many-meeting
// section clashes through any one of its meetings.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { clash, fridayOverlap, overlapDays, PERMITTED_OVERLAP_DAYS } = await import("./final-check.ts");
const { clash: pageClash } = await import("../app/(app)/results/logic.ts");

const python = existsSync(".venv/bin/python") ? ".venv/bin/python" : existsSync(".venv/Scripts/python.exe") ? ".venv/Scripts/python.exe" : "python";
const S = (mini, meetings) => ({ course: "x", section: "A", title: "", units: 12, mini, meetings, capacity: 0, enrolled: 0 });
const M = (days, start, end) => ({ days, start, end });

/** [a, b, conflict, friday overlap] — what the rule says, written out by hand. */
const CASES = [
  // Monday to Thursday: a conflict on each day
  ...[..."MTWR"].map((d) => [S("F", [M(d, 600, 680)]), S("F", [M(d, 620, 700)]), true, false]),
  // the weekend too
  ...[..."SU"].map((d) => [S("F", [M(d, 600, 680)]), S("F", [M(d, 620, 700)]), true, false]),
  // a Friday-only overlap is permitted (the MS-DA case: MW + F against TR + F)
  [S("F", [M("F", 930, 1010)]), S("F", [M("F", 930, 1010)]), false, true],
  [S("F", [M("MW", 570, 650), M("F", 930, 1010)]), S("F", [M("TR", 570, 650), M("F", 930, 1010)]), false, true],
  // a Friday overlap beside a Thursday one: a conflict (and a Friday overlap too)
  [S("F", [M("RF", 930, 1010)]), S("F", [M("RF", 930, 1010)]), true, true],
  // mini "F" is the full semester, not Friday: two full-semester Thursday classes clash
  [S("F", [M("R", 600, 680)]), S("F", [M("R", 630, 700)]), true, false],
  // different minis never meet; a full-semester section meets both halves
  [S("1", [M("M", 600, 680)]), S("2", [M("M", 600, 680)]), false, false],
  [S("1", [M("M", 600, 680)]), S("F", [M("M", 600, 680)]), true, false],
  [S("2", [M("F", 600, 680)]), S("F", [M("F", 600, 680)]), false, true],
  // touching intervals do not overlap; a one-minute overlap does
  [S("F", [M("M", 600, 680)]), S("F", [M("M", 680, 760)]), false, false],
  [S("F", [M("M", 600, 680)]), S("F", [M("M", 679, 760)]), true, false],
  // the same time on different days is no overlap
  [S("F", [M("MW", 600, 680)]), S("F", [M("TR", 600, 680)]), false, false],
  // a TBA section (no meeting time) never clashes with anything, and overlaps nothing on a Friday either
  [S("F", []), S("F", [M("MTWRF", 0, 1440)]), false, false],
  [S("F", []), S("F", []), false, false],
  // a later meeting of a many-meeting section still counts
  [S("F", [M("M", 540, 620), M("W", 900, 980)]), S("F", [M("W", 930, 1010)]), true, false],
];

test("final-check clash / fridayOverlap and results/logic clash agree with the rule on every case", () => {
  assert.equal(PERMITTED_OVERLAP_DAYS, "F");
  CASES.forEach(([a, b, conflict, friday], i) => {
    assert.equal(clash(a, b), conflict, `final-check clash, case ${i}`);
    assert.equal(clash(b, a), conflict, `final-check clash is symmetric, case ${i}`);
    assert.equal(pageClash(a, b), conflict, `results/logic clash, case ${i}`);
    assert.equal(pageClash(b, a), conflict, `results/logic clash is symmetric, case ${i}`);
    assert.equal(fridayOverlap(a, b), friday, `fridayOverlap, case ${i}`);
    // the Friday reader and the conflict reader are the two halves of overlapDays: nothing falls between them
    const days = overlapDays(a, b);
    assert.equal(days.some((d) => d !== "F"), conflict, `overlapDays, case ${i}`);
    assert.equal(days.includes("F"), friday, `overlapDays Friday, case ${i}`);
  });
});

test("the engine (models.Section.conflicts_with / friday_overlap_with, through Python) says the same on every case", () => {
  const code = `import json, sys
from scheduler.models import Meeting, Section
body = json.load(sys.stdin)
def sec(s):
    return Section("x", "A", "", 12, s["mini"], [Meeting(m["days"], m["start"], m["end"]) for m in s["meetings"]])
out = []
for a, b in body:
    x, y = sec(a), sec(b)
    out.append([x.conflicts_with(y), y.conflicts_with(x), x.friday_overlap_with(y), x.time_tba or y.time_tba])
print(json.dumps(out))`;
  const out = spawnSync(python, ["-c", code], { input: JSON.stringify(CASES.map(([a, b]) => [a, b])), encoding: "utf8", env: { ...process.env, PYTHONUTF8: "1" } });
  assert.equal(out.status, 0, out.stderr);
  const engine = JSON.parse(out.stdout);
  CASES.forEach(([, , conflict, friday], i) => {
    const [ab, ba, fri, tba] = engine[i];
    assert.equal(ab, conflict, `engine conflicts_with, case ${i}`);
    assert.equal(ba, conflict, `engine conflicts_with is symmetric, case ${i}`);
    assert.equal(fri, friday, `engine friday_overlap_with, case ${i}`);
    if (tba) assert.equal(conflict || friday, false, `a TBA section never clashes or overlaps, case ${i}`);
  });
});
