// node --test src/lib/conflict-gate.test.mjs — 2026-11-05 (the owner's rule: a Monday-to-Thursday overlap is a hard
// conflict, never saved; a Friday overlap is allowed). The server refuses a save that would put a student into a NEW
// time conflict, naming the clash and the real alternates (the moved course's other sections that fit that student's
// week, with how each differs: alternates.ts); a batch (Review's swap with another student, an Ask plan, a hand-posted
// list) is refused the same way; conflicts the base version already had never block a later save; and two sections in
// different minis at one clock time are no conflict. There is no "Save anyway" in any page (the owner's direction, after
// Erin's live test at the earliest), and since the PR #131 review not in the API either: change.conflictOverride is
// still accepted and recorded on the change (older stored versions carry it) but no longer lets a save through. Before the gate the flag was only recorded:
// checkAssignments ran with allowConflicts for every edit and batch, so the body's clashes were kept whatever the
// request said. Runs the REAL versions route against the in-memory Firestore (src/lib/test-firestore.mjs). Synthetic
// ids and programs (advisor-fixture.mjs).
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { newConflicts, hardConflicts } = await import("./final-check.ts");
const { newConflictMessage } = await import("./store.ts");
const { gzipSync } = await import("node:zlib");

const API = new URL("../app/api/", import.meta.url);
const R = { versions: await import(new URL("terms/[termId]/runs/[runId]/versions/route.ts", API).href) };

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  forgetNoAccess(fx.ERIN);
  return env;
}
const params = { termId: "t1", runId: "r1" };
const post = (body) => fx.call(R.versions, "POST", { email: fx.ERIN, params, body }, env);
const head = () => env.db.read("terms/t1/runs/r1").headVersionId;
const rowsOf = (versionId) => JSON.parse(gunzipSync(env.db.read(`terms/t1/runs/r1/versions/${versionId}`).assignments).toString("utf8"));
/** The fixture's rows with one student's section of one course changed (the client sends the whole list). */
const moved = (rows, student, course, to) => rows.map((r) => (r[0] === student && r[1] === course ? [r[0], r[1], to, true] : r));
const edit = (kind, baseVersionId, rows, change, extra = {}) =>
  post({ kind, baseVersionId, reason: "testing the conflict gate", assignments: rows, unplaced: fx.unplaced(), summary: fx.SUMMARY, change, ...extra });

// x00000001 (BIDA) sits in 95-703 A (MW 9:00) and 95-891 A (TR 9:00); 95-703 C meets TR 9:00 with one empty seat
const INTO_C = moved(fx.assignments(), "x00000001", "95-703", "95-703 C");

test("a move into a Monday-to-Thursday overlap is refused (400) with the real alternates named, and nothing is written", async () => {
  fresh();
  const r = await edit("move", "v1", INTO_C, { student: "x00000001", course: "95-703" });
  assert.equal(r.status, 400, r.text);
  // the clash, the rule, then the alternates: B fits the week (same days, later) but is full; C is the clash itself
  assert.equal(
    r.json.error,
    "This change would put x00000001: 95-703 C and 95-891 A meet at the same time Monday to Thursday. A Monday-to-Thursday overlap is never saved; a Friday overlap is allowed and needs nothing. " +
      "Sections of 95-703 that fit this student's week: A → B (same days, different time; full, 3 / 3).",
  );
  assert.doesNotMatch(r.json.error, /Save anyway/, "no override is offered");
  assert.equal(head(), "v1", "the head did not move");
  assert.equal(env.db.list("terms/t1/runs/r1/versions").length, 1);
  assert.equal(env.db.list("terms/t1/audit").length, 0, "no audit event for a refused save");
});

test("change.conflictOverride no longer lets a Mon-Thu clash through (PR #131 review): the same move with the flag is refused, nothing written", async () => {
  fresh();
  const r = await edit("move", "v1", INTO_C, { student: "x00000001", course: "95-703", conflictOverride: true, conflictsWith: "95-891 A" });
  assert.equal(r.status, 400, r.text);
  assert.match(r.json.error, /A Monday-to-Thursday overlap is never saved/);
  assert.equal(env.db.list("terms/t1/runs/r1/versions").length, 1);
  assert.equal(head(), "v1");
});

test("a Friday overlap is allowed: the move saves without any flag and counts no conflict", async () => {
  fresh();
  // 95-703 D meets Friday 9:00–10:20; x00000101 (MAM) already has 93-801 A on Friday 9:00–12:00
  const ds = fx.dataset();
  ds.sections.push({ course: "95-703", section: "D", title: "Database Management", units: 12, mini: "F", meetings: [{ days: "F", start: 540, end: 620 }], capacity: 5, enrolled: 0 });
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gzipSync(Buffer.from(JSON.stringify(ds))) });
  const rows = moved(fx.assignments(), "x00000101", "95-703", "95-703 D");
  const r = await edit("move", "v1", rows, { student: "x00000101", course: "95-703" });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.version.summary.hardConflicts, 0);
  assert.deepEqual(rowsOf(r.json.version.id).find((a) => a[0] === "x00000101" && a[1] === "95-703"), ["x00000101", "95-703", "95-703 D", true]);
});

test("a batch (Review's swap, an Ask list) that would create a time conflict is refused; one that creates none saves", async () => {
  fresh();
  const bad = post({ kind: "batch", baseVersionId: "v1", reason: "swap", actions: [{ kind: "move", andrewId: "x00000001", course: "95-703", to: "95-703 C" }] });
  const r = await bad;
  assert.equal(r.status, 400, r.text);
  assert.match(r.json.error, /would create 1 time conflict: x00000001: 95-703 C and 95-891 A/);
  assert.match(r.json.error, /A swap or an Ask change never keeps a time conflict\. Sections of 95-703 that fit this student's week: A → B \(same days, different time; full, 3 \/ 3\)\.$/);
  assert.doesNotMatch(r.json.error, /Save anyway/);
  assert.equal(head(), "v1");
  // x00000001 (A, MW 9:00) and x00000003 (B, MW 13:00) swap: neither week clashes
  const ok = await post({ kind: "batch", baseVersionId: "v1", reason: "swap", actions: [{ kind: "swap", andrewId: "x00000001", otherAndrewId: "x00000003", course: "95-703" }] });
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.json.version.summary.hardConflicts, 0);
  const rows = rowsOf(ok.json.version.id);
  assert.equal(rows.find((a) => a[0] === "x00000001" && a[1] === "95-703")[2], "95-703 B");
  assert.equal(rows.find((a) => a[0] === "x00000003" && a[1] === "95-703")[2], "95-703 A");
});

test("newConflicts: only the pairs the save adds, for the named students; the message names the first pair", () => {
  const ds = fx.dataset();
  const before = fx.assignments();
  assert.deepEqual(hardConflicts(ds, before), []);
  assert.deepEqual(newConflicts(ds, before, INTO_C), [["x00000001", "95-703 C", "95-891 A"]]);
  assert.deepEqual(newConflicts(ds, before, INTO_C, ["x00000002"]), [], "another student's rows are not read");
  assert.deepEqual(newConflicts(ds, INTO_C, INTO_C), [], "a pair already in the base is never new");
  assert.deepEqual(newConflicts(ds, INTO_C, moved(INTO_C, "x00000001", "95-703", "95-703 A")), [], "resolving one adds none");
  const found = [["s1", "a A", "b B"], ["s2", "c C", "d D"]];
  assert.match(newConflictMessage(found, "edit"), /^This change would put s1: a A and b B meet at the same time Monday to Thursday \(and 1 more\)\./);
  assert.match(newConflictMessage(found, "batch"), /^This change would create 2 time conflicts: s1: a A and b B/);
  assert.doesNotMatch(newConflictMessage(found, "edit"), /Save anyway/);
  assert.ok(newConflictMessage(found, "edit", "Sections of x that fit this student's week: A → B (MW → TR).").endsWith(" Sections of x that fit this student's week: A → B (MW → TR)."));
  assert.ok(newConflictMessage(found, "batch", "").endsWith("never keeps a time conflict."), "no alternates: no trailing space");
});

test("minis through the real route: the other half at one clock time saves with no conflict; the full section there is refused with the alternates", async () => {
  fresh();
  // 95-891 M2 (second half) and 95-703 A3 (first half) both meet TR 9:00; 95-703 C (full semester) meets TR 9:00 too
  const ds = fx.dataset();
  ds.sections.push({ course: "95-891", section: "M2", title: "Python", units: 6, mini: "2", meetings: [{ days: "TR", start: 540, end: 620 }], capacity: 10, enrolled: 0 });
  ds.sections.push({ course: "95-703", section: "A3", title: "Database Management", units: 6, mini: "1", meetings: [{ days: "TR", start: 540, end: 620 }], capacity: 5, enrolled: 0 });
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gzipSync(Buffer.from(JSON.stringify(ds))) });
  // step 1: x00000001's 95-891 to the second-half M2 (beside 95-703 A, MW 9:00: no overlap at all)
  const one = await edit("move", "v1", moved(fx.assignments(), "x00000001", "95-891", "95-891 M2"), { student: "x00000001", course: "95-891" });
  assert.equal(one.status, 201, one.text);
  // step 2: 95-703 to the first-half A3 at the very clock M2 meets: different halves, no conflict
  const two = await edit("move", one.json.version.id, moved(rowsOf(one.json.version.id), "x00000001", "95-703", "95-703 A3"), { student: "x00000001", course: "95-703" });
  assert.equal(two.status, 201, two.text);
  assert.equal(two.json.version.summary.hardConflicts, 0);
  // step 3: the full-semester C at that clock covers the second half too: refused, with A (a seat) and B (full) offered
  const three = await edit("move", two.json.version.id, moved(rowsOf(two.json.version.id), "x00000001", "95-703", "95-703 C"), { student: "x00000001", course: "95-703" });
  assert.equal(three.status, 400, three.text);
  assert.equal(
    three.json.error,
    "This change would put x00000001: 95-703 C and 95-891 M2 meet at the same time Monday to Thursday. A Monday-to-Thursday overlap is never saved; a Friday overlap is allowed and needs nothing. " +
      "Sections of 95-703 that fit this student's week: A3 → A (the full semester instead of mini 1, TR → MW), A3 → B (the full semester instead of mini 1, TR → MW, different time; full, 3 / 3).",
  );
  assert.equal(head(), two.json.version.id, "nothing written");
});

test("a swap that drops the clashing course in the same save is clash-free and saves (PR #131 review, Codex); a clash with a kept course is still refused", async () => {
  fresh();
  // x00000001 (BIDA) holds 95-703 A (MW 9:00) and 95-891 A (TR 9:00); 95-703 C (TR 9:00, one empty seat) clashes with
  // 95-891 A only. The panel sends the week after the drop: 95-703 moved to C, 95-891 gone, its required row unplaced.
  const rows = moved(fx.assignments(), "x00000001", "95-703", "95-703 C").filter((r) => !(r[0] === "x00000001" && r[1] === "95-891"));
  const unplaced = [...fx.unplaced(), ["x00000001", "95-891", "dropped by a manual change"]];
  const ok = await edit("swap", "v1", rows, { student: "x00000001", course: "95-703", alsoDrop: "95-891" }, { unplaced });
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.json.version.summary.hardConflicts, 0);
  const saved = rowsOf(ok.json.version.id);
  assert.equal(saved.find((a) => a[0] === "x00000001" && a[1] === "95-703")[2], "95-703 C");
  assert.equal(saved.find((a) => a[0] === "x00000001" && a[1] === "95-891"), undefined, "the dropped course is gone");
  // the same move with a different course dropped keeps 95-891 A in the week: refused, nothing written
  fresh();
  const ds = fx.dataset();
  ds.sections.push({ course: "93-801", section: "B", title: "Stats", units: 12, mini: "F", meetings: [{ days: "F", start: 780, end: 860 }], capacity: 5, enrolled: 0 });
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gzipSync(Buffer.from(JSON.stringify(ds))) });
  const withExtra = [...fx.assignments(), ["x00000001", "93-801", "93-801 B", false]];
  const base = await edit("add", "v1", withExtra, { student: "x00000001", course: "93-801" });
  assert.equal(base.status, 201, base.text);
  const bad = await edit(
    "swap",
    base.json.version.id,
    moved(withExtra, "x00000001", "95-703", "95-703 C").filter((r) => !(r[0] === "x00000001" && r[1] === "93-801")),
    { student: "x00000001", course: "95-703", alsoDrop: "93-801" },
  );
  assert.equal(bad.status, 400, bad.text);
  assert.match(bad.json.error, /95-703 C and 95-891 A meet at the same time Monday to Thursday/);
  assert.equal(head(), base.json.version.id, "nothing written");
});
