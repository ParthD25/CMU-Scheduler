// node --test src/lib/baseline-locks.test.mjs — issue #118, the pure rule: a hand move back to the section a pair had
// in the run's first version takes that version's lock flag; every other pair keeps the caller's flag.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { restoreBaselineLocks, movedBackNote } = await import("./baseline-locks.ts");

const X = "x00000003";
const baseline = [
  [X, "95-703", "95-703 B", false], // the engine placed it, unlocked
  ["x00000001", "95-703", "95-703 A", true], // kept from the Master sheet, locked
  ["x00000004", "95-703", "95-703 B", false],
];

test("B -> C -> B: the row comes back unlocked, as version 1 had it (HEAD saved it locked)", () => {
  const before = [[X, "95-703", "95-703 C", true], baseline[1], baseline[2]];
  const after = [[X, "95-703", "95-703 B", true], baseline[1], baseline[2]];
  const r = restoreBaselineLocks(baseline, before, after);
  assert.deepEqual(r.assignments[0], [X, "95-703", "95-703 B", false]);
  assert.deepEqual(r.restored, [{ student: X, course: "95-703", locked: false }]);
  assert.equal(movedBackNote(r.restored), "; moved back; lock cleared");
  assert.deepEqual(r.assignments.slice(1), [baseline[1], baseline[2]], "other pairs untouched");
});

test("a row locked before the first move stays locked, and the note says so", () => {
  const before = [baseline[0], ["x00000001", "95-703", "95-703 B", true], baseline[2]];
  const after = [baseline[0], ["x00000001", "95-703", "95-703 A", true], baseline[2]];
  const r = restoreBaselineLocks(baseline, before, after);
  assert.deepEqual(r.assignments[1], ["x00000001", "95-703", "95-703 A", true]);
  assert.deepEqual(r.restored, [{ student: "x00000001", course: "95-703", locked: true }]);
  assert.equal(movedBackNote(r.restored), "; moved back; lock kept");
  // the baseline lock wins even when "Lock after saving" was unticked
  const unticked = restoreBaselineLocks(baseline, before, [baseline[0], ["x00000001", "95-703", "95-703 A", false], baseline[2]]);
  assert.equal(unticked.assignments[1][3], true);
});

test("a move to a third section, a pair the baseline never placed, and an unmoved pair keep the caller's flag", () => {
  const toD = restoreBaselineLocks(baseline, [[X, "95-703", "95-703 C", true]], [[X, "95-703", "95-703 D", true]]);
  assert.deepEqual([toD.assignments[0][3], toD.restored, movedBackNote(toD.restored)], [true, [], ""]);
  const never = restoreBaselineLocks(baseline, [], [["x00000009", "95-703", "95-703 B", true]]);
  assert.deepEqual([never.assignments[0][3], never.restored], [true, []]);
  // a lock-only change on a pair already in its baseline section is not a move back (kind lock never gets here anyway)
  const lockOnly = restoreBaselineLocks(baseline, [baseline[0]], [[X, "95-703", "95-703 B", true]]);
  assert.deepEqual([lockOnly.assignments[0][3], lockOnly.restored], [true, []]);
});

test("a pair dropped by hand and added back into its first-version section is a move back too", () => {
  const r = restoreBaselineLocks(baseline, [baseline[1], baseline[2]], [baseline[1], baseline[2], [X, "95-703", "95-703 B", true]]);
  assert.deepEqual(r.assignments[2], [X, "95-703", "95-703 B", false]);
  assert.equal(r.restored.length, 1);
});

test("a swap that puts two pairs back with different first-version flags says 'locks restored'", () => {
  const before = [[X, "95-703", "95-703 C", true], ["x00000001", "95-703", "95-703 B", true], baseline[2]];
  const after = [[X, "95-703", "95-703 B", true], ["x00000001", "95-703", "95-703 A", true], baseline[2]];
  const r = restoreBaselineLocks(baseline, before, after);
  assert.deepEqual(r.assignments.slice(0, 2), [[X, "95-703", "95-703 B", false], ["x00000001", "95-703", "95-703 A", true]]);
  assert.equal(movedBackNote(r.restored), "; moved back; locks restored");
});
