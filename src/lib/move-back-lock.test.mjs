// node --test src/lib/move-back-lock.test.mjs — issue #118 through the REAL routes on the in-memory Firestore: a hand
// move that puts a row back into the section it had in the run's first version restores that version's lock flag
// (Review's move panel, an advisor's direct edit, an approval on the FINAL run, a drop then add, a swap back), says so
// in the version note, and leaves the Ask and Undo paths as they were. Fixture: x00000003 95-703 B unlocked in v1;
// 95-703 C (0/1) is free for it.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { gunzipSync, gzipSync } = await import("node:zlib");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  versions: await route("terms/[termId]/runs/[runId]/versions"),
  changes: await route("terms/[termId]/changes"),
  revert: await route("terms/[termId]/changes/revert"),
  advisorChanges: await route("advisor/terms/[termId]/changes"),
  advisorRevert: await route("advisor/terms/[termId]/changes/revert"),
  requests: await route("advisor/terms/[termId]/requests"),
  staffRequests: await route("terms/[termId]/requests"),
};
const EDIE = "edie@school.edu"; // BIDA, Can edit
const X = "x00000003";
const r1 = { termId: "t1", runId: "r1" };
const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed(`access/${EDIE}`, fx.advisorDoc(["BIDA"], { access: "edit", download: false }));
  for (const e of [EDIE, fx.ERIN, fx.ED]) forgetNoAccess(e);
  return env;
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
const head = () => env.db.read("terms/t1/runs/r1").headVersionId;
const versionDoc = (id) => env.db.read(`terms/t1/runs/r1/versions/${id}`);
const rowsOf = (id) => JSON.parse(gunzipSync(versionDoc(id).assignments).toString());
const unplacedOf = (id) => JSON.parse(gunzipSync(versionDoc(id).unplaced).toString());
const rowOf = (id, student = X, course = "95-703") => rowsOf(id).find((a) => a[0] === student && a[1] === course) ?? null;

/** Review's move panel: the one pair changes (locked, the panel's default), everything else as the head has it. */
async function moveByHand(student, course, to, { email = fx.ERIN, lock = true, kind = "move", extra = {} } = {}) {
  const h = head();
  const assignments = rowsOf(h).map((a) => (a[0] === student && a[1] === course ? [a[0], a[1], to, lock] : a));
  const r = await call(R.versions, "POST", {
    email,
    params: r1,
    body: { kind, baseVersionId: h, reason: "moved by hand", assignments, unplaced: unplacedOf(h), summary: fx.SUMMARY, change: { student, course }, ...extra },
  });
  assert.equal(r.status, 201, r.text);
  return r.json.version;
}
const chainDetails = (versionId) => env.db.list("audit_chain").find((e) => e.target?.versionId === versionId)?.details;

test("Review: B -> C -> B ends unlocked with 'moved back; lock cleared'; a move to a new section still locks", async () => {
  fresh();
  const toC = await moveByHand(X, "95-703", "95-703 C");
  assert.deepEqual(rowOf(toC.id), [X, "95-703", "95-703 C", true], "a move to a new section is locked so a re-run keeps it");
  assert.equal(versionDoc(toC.id).reason, "moved by hand");
  const back = await moveByHand(X, "95-703", "95-703 B");
  assert.deepEqual(rowOf(back.id), [X, "95-703", "95-703 B", false], "back where the engine put it: unlocked again");
  assert.equal(versionDoc(back.id).reason, "moved by hand; moved back; lock cleared");
  const details = chainDetails(back.id);
  assert.deepEqual([details.locksChanged, details.locksRestored], [1, [{ student: X, course: "95-703", locked: false }]]);
  assert.equal(chainDetails(toC.id).locksRestored, undefined, "no note on the way out");
  // Review's own Undo after the detour still copies the parent byte for byte (the locked C row comes back)
  const undo = await call(R.versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "undo", baseVersionId: back.id, reason: "undo" } });
  assert.equal(undo.status, 201, undo.text);
  assert.deepEqual(rowsOf(undo.json.version.id), rowsOf(toC.id));
});

// 2026-11-19 (review of #157): Firestore runs the save's callback again after an aborted commit. The note is built per
// attempt, so a save that is tried twice still says it once.
test("a move back whose save is tried twice says 'moved back; lock cleared' once", async () => {
  fresh();
  await moveByHand(X, "95-703", "95-703 C");
  env.db._abortOnce = async () => {}; // the first attempt is lost, as when another save commits in between
  const back = await moveByHand(X, "95-703", "95-703 B");
  assert.equal(env.db._abortOnce, null, "the save ran twice");
  const once = "moved by hand; moved back; lock cleared";
  assert.equal(back.reason, once);
  assert.equal(versionDoc(back.id).reason, once);
  assert.equal(chainDetails(back.id).reason, once);
  assert.deepEqual(env.db.list("terms/t1/audit").filter((e) => e.versionId === back.id).map((e) => e.reason), [once]);
});

test("a row locked before the first move stays locked ('lock kept'), even with 'Lock after saving' unticked", async () => {
  fresh();
  // x00000004 95-703 B kept from the Master sheet: locked in v1
  const rows = fx.assignments().map((a) => (a[0] === "x00000004" && a[1] === "95-703" ? [a[0], a[1], a[2], true] : a));
  env.seed("terms/t1/runs/r1/versions/v1", { ...versionDoc("v1"), assignments: gz(rows) });
  await moveByHand("x00000004", "95-703", "95-703 C");
  const back = await moveByHand("x00000004", "95-703", "95-703 B", { lock: false });
  assert.deepEqual(rowOf(back.id, "x00000004"), ["x00000004", "95-703", "95-703 B", true]);
  assert.equal(versionDoc(back.id).reason, "moved by hand; moved back; lock kept");
  // a Lock on a row already in its first-version section is still a lock (the rule runs on moves only)
  const lock = await call(R.versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "lock", baseVersionId: head(), reason: "keep", change: { student: X, course: "95-703" } } });
  assert.equal(lock.status, 201, lock.text);
  assert.equal(rowOf(lock.json.version.id)[3], true);
});

test("an advisor's direct edit back, and an advisor's revert of her own move, both end unlocked", async () => {
  fresh();
  const edit = (to) => call(R.advisorChanges, "POST", { email: EDIE, params: { termId: "t1" }, body: { reason: "afternoons", baseVersionId: head(), student: X, course: "95-703", to } });
  const out = await edit("95-703 C");
  assert.equal(out.status, 201, out.text);
  assert.equal(rowOf(out.json.versionId)[3], true);
  const back = await edit("95-703 B");
  assert.equal(back.status, 201, back.text);
  assert.deepEqual(rowOf(back.json.versionId), [X, "95-703", "95-703 B", false]);
  assert.match(versionDoc(back.json.versionId).reason, /; moved back; lock cleared$/);
  // a revert of a move out is a hand move back to the first-version section: unlocked, not locked as before #118
  const again = await edit("95-703 C");
  assert.equal(again.status, 201, again.text);
  const revert = await call(R.advisorRevert, "POST", { email: EDIE, params: { termId: "t1" }, body: { versionId: again.json.versionId } });
  assert.equal(revert.status, 201, revert.text);
  assert.deepEqual(rowOf(head()), [X, "95-703", "95-703 B", false]);
});

test("Ask is unchanged: a single Apply back stays locked; an Ask undo restores the parent's flags with no note", async () => {
  fresh();
  await moveByHand(X, "95-703", "95-703 C");
  const askBack = await call(R.changes, "POST", { email: fx.ERIN, params: { termId: "t1" }, body: { student: X, course: "95-703", to: "95-703 B", reason: "from Ask", baseVersionId: head() } });
  assert.equal(askBack.status, 201, askBack.text);
  assert.deepEqual(rowOf(askBack.json.versionId), [X, "95-703", "95-703 B", true], "Ask's own rule: the placement is locked");
  assert.doesNotMatch(versionDoc(askBack.json.versionId).reason, /moved back/);
  // Ask undo of that Apply: the parent's row (C, locked) comes back as it was
  const undo = await call(R.revert, "POST", { email: fx.ERIN, params: { termId: "t1" }, body: { versionId: askBack.json.versionId } });
  assert.equal(undo.status, 201, undo.text);
  assert.deepEqual(rowOf(head()), [X, "95-703", "95-703 C", true]);
  assert.doesNotMatch(versionDoc(head()).reason, /moved back/);
});

test("drop then add back, and a swap out then back, both restore the first-version flag", async () => {
  fresh();
  const h = head();
  const drop = await call(R.versions, "POST", {
    email: fx.ERIN,
    params: r1,
    body: { kind: "drop", baseVersionId: h, reason: "drop", assignments: rowsOf(h).filter((a) => !(a[0] === X && a[1] === "95-703")), unplaced: [...unplacedOf(h), [X, "95-703", "dropped by a manual change"]], summary: fx.SUMMARY, change: { student: X, course: "95-703" } },
  });
  assert.equal(drop.status, 201, drop.text);
  const add = await call(R.versions, "POST", {
    email: fx.ERIN,
    params: r1,
    body: { kind: "add", baseVersionId: head(), reason: "add", assignments: [...rowsOf(head()), [X, "95-703", "95-703 B", true]], unplaced: unplacedOf(head()).filter((u) => !(u[0] === X && u[1] === "95-703")), summary: fx.SUMMARY, change: { student: X, course: "95-703" } },
  });
  assert.equal(add.status, 201, add.text);
  assert.deepEqual(rowOf(add.json.version.id), [X, "95-703", "95-703 B", false]);
  assert.equal(versionDoc(add.json.version.id).reason, "add; moved back; lock cleared");
  // swap: 95-703 for 93-801 (locked), then 93-801 back for 95-703 in its first-version section
  const out = await call(R.versions, "POST", {
    email: fx.ERIN,
    params: r1,
    body: { kind: "swap", baseVersionId: head(), reason: "swap", assignments: [...rowsOf(head()).filter((a) => !(a[0] === X && a[1] === "95-703")), [X, "93-801", "93-801 A", true]], unplaced: unplacedOf(head()), summary: fx.SUMMARY, change: { student: X, course: "93-801", alsoDrop: "95-703" } },
  });
  assert.equal(out.status, 201, out.text);
  assert.deepEqual(rowOf(out.json.version.id, X, "93-801"), [X, "93-801", "93-801 A", true], "a pair the first version never placed keeps the lock");
  const back = await call(R.versions, "POST", {
    email: fx.ERIN,
    params: r1,
    body: { kind: "swap", baseVersionId: head(), reason: "swap back", assignments: [...rowsOf(head()).filter((a) => !(a[0] === X && a[1] === "93-801")), [X, "95-703", "95-703 B", true]], unplaced: unplacedOf(head()), summary: fx.SUMMARY, change: { student: X, course: "95-703", alsoDrop: "93-801" } },
  });
  assert.equal(back.status, 201, back.text);
  assert.deepEqual(rowOf(back.json.version.id), [X, "95-703", "95-703 B", false]);
  assert.equal(rowOf(back.json.version.id, X, "93-801"), null);
});

test("Review's 'swap with another student' (a hand batch): the pair swapped back into its first-version section ends unlocked", async () => {
  fresh();
  const moved = await moveByHand(X, "95-703", "95-703 C");
  assert.deepEqual(rowOf(moved.id), [X, "95-703", "95-703 C", true]);
  // MovePanel.tsx: kind batch, one seat-swap action, no via
  const r = await call(R.versions, "POST", {
    email: fx.ERIN,
    params: r1,
    body: { kind: "batch", baseVersionId: head(), reason: "swap seats", actions: [{ kind: "swap", andrewId: X, otherAndrewId: "x00000004", course: "95-703" }] },
  });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(rowOf(r.json.version.id), [X, "95-703", "95-703 B", false]);
  assert.deepEqual(rowOf(r.json.version.id, "x00000004"), ["x00000004", "95-703", "95-703 C", false], "the other student's own flag travels with her");
  assert.match(versionDoc(r.json.version.id).reason, /; moved back; lock cleared$/);
  assert.deepEqual(chainDetails(r.json.version.id).locksRestored, [{ student: X, course: "95-703", locked: false }]);
});

test("FINAL run: an approved request that moves the row back to its first-version section saves it unlocked, still amendsFinal", async () => {
  fresh();
  env.seed("terms/t1", { ...env.db.read("terms/t1"), status: "final", finalRunId: "r1" });
  env.seed("terms/t1/runs/r1", { ...env.db.read("terms/t1/runs/r1"), status: "final", finalizedBy: fx.ERIN, finalizedAt: fx.past(1) });
  const request = async (to) => {
    const r = await call(R.requests, "POST", { email: EDIE, params: { termId: "t1" }, body: { runId: "r1", versionId: head(), student: X, course: "95-703", to, reason: "afternoons" } });
    assert.equal(r.status, 201, r.text);
    return r.json.request.id;
  };
  const approve = async (id, expectFrom) => {
    const r = await call(R.staffRequests, "POST", { email: fx.ERIN, params: { termId: "t1" }, body: { id, action: "approve", expectFrom } });
    assert.equal(r.status, 200, r.text);
    return r.json.applied.versionId;
  };
  const out = await approve(await request("95-703 C"), "95-703 B");
  assert.deepEqual([rowOf(out)[3], versionDoc(out).amendsFinal], [true, true]);
  const back = await approve(await request("95-703 B"), "95-703 C");
  assert.deepEqual(rowOf(back), [X, "95-703", "95-703 B", false]);
  assert.equal(versionDoc(back).amendsFinal, true);
  assert.match(versionDoc(back).reason, /; moved back; lock cleared$/);
});
