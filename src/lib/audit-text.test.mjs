import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (err) {
      if (/^\.\.?\//.test(spec)) return next(`${spec}.ts`, ctx);
      throw err;
    }
  },
});

const { describeMoveAudit, describeStudentEvent, describeUndoChange, shortSection } = await import("./audit-text.ts");

test("describeUndoChange shows student, course, and reversed from/to", () => {
  const line = describeUndoChange(
    { student: "x00000001", course: "95-891", from: "95-891 B", to: "95-891 A", meta: { undoneKind: "move" } },
    "#1",
  );
  assert.equal(line, "x00000001 · 95-891 B → A");
  assert.equal(describeUndoChange({ student: null, course: null, from: null, to: null, meta: {} }, "#1"), "Run #1 · undo");
});

test("describeStudentEvent lists undo in per-student history", () => {
  assert.equal(
    describeStudentEvent({ action: "undo", course: "95-891", from: "95-891 B", to: "95-891 A", meta: {} }),
    "Undid 95-891 B → A",
  );
  assert.equal(describeStudentEvent({ action: "move", course: "95-891", from: "95-891 A", to: "95-891 B", meta: {} }), "Moved 95-891 A → B");
  assert.equal(
    describeStudentEvent({
      action: "move",
      course: "95-891",
      from: "95-891 A",
      to: "95-891 B",
      meta: { conflictOverride: true, conflictsWith: "95-796 A" },
    }),
    "Moved 95-891 A → B (clash kept under the old rule · conflicts with 95-796 A)",
  );
});

test("describeMoveAudit labels a conflict override", () => {
  const plain = describeMoveAudit({ course: "95-891", from: "95-891 A", to: "95-891 B", meta: {} });
  assert.equal(plain.label, "Move");
  assert.equal(plain.change, "A → B");
  const forced = describeMoveAudit({
    course: "95-891",
    from: "95-891 A",
    to: "95-891 B",
    meta: { conflictOverride: true, conflictsWith: "95-796 A" },
  });
  assert.equal(forced.label, "Move (clash kept under the old rule)"); // 2026-11-10: an old row; no button or flag makes one now
  assert.match(forced.change, /conflicts with 95-796 A/);
});

test("shortSection drops the course prefix", () => {
  assert.equal(shortSection("95-891 B", "95-891"), "B");
  assert.equal(shortSection(null, "95-891"), "—");
});

test("advisor change requests read as requests in a student's history (brief 4)", async () => {
  const { describeStudentEvent } = await import("./audit-text.ts");
  assert.equal(
    describeStudentEvent({ action: "change_approved", course: "95-703", from: "95-703 B", to: "95-703 C", meta: { toCourse: "95-703" } }),
    "Advisor request approved: 95-703 B → C",
  );
  assert.equal(
    describeStudentEvent({ action: "change_requested", course: "90-707", from: null, to: "90-711 A", meta: { toCourse: "90-711" } }),
    "Advisor request sent: 90-707 — → 90-711 A",
  );
});
