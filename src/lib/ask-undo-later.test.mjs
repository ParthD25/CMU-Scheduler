// node --test src/lib/ask-undo-later.test.mjs — round 8: an Ask plan is undone LATER, after other changes, through the
// REAL route handlers on the in-memory Firestore. Apply records the plan on the version (via "ask", plan); POST
// /changes/revert takes the rows still as the plan left them back as ONE version, names the rows someone changed
// since and leaves them, restores the lock flags of the version before the plan, and refuses when nothing can go
// back; GET /changes?history=1 lists what Ask did with undoneBy. Synthetic ids only.
//   Extra section for these tests: 95-703 D (MW 16:00, max 5), and x00000004's 95-703 B row is LOCKED in v1.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const E = await import("./edits.ts");
const P = await import("./ask-plan.ts");
const { chain, assertChainOk } = await import("./chain-test.mjs");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  ask: await route("assistant/ask"),
  versions: await route("terms/[termId]/runs/[runId]/versions"),
  changes: await route("terms/[termId]/changes"),
  revert: await route("terms/[termId]/changes/revert"),
};

const t1 = { termId: "t1" };
const r1 = { termId: "t1", runId: "r1" };
const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));
const ungz = (b) => JSON.parse(gunzipSync(b).toString());

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  const ds = fx.dataset();
  ds.sections.push({ course: "95-703", section: "D", title: "Databases", units: 12, mini: "F", meetings: [{ days: "MW", start: 960, end: 1040 }], capacity: 5, enrolled: 0 });
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds) });
  // one row locked before any plan: the undo must give it back locked, and the unlocked ones unlocked
  const rows = fx.assignments().map((a) => (a[0] === "x00000004" && a[1] === "95-703" ? [a[0], a[1], a[2], true] : a));
  env.seed("terms/t1/runs/r1/versions/v1", { ...env.db.read("terms/t1/runs/r1/versions/v1"), assignments: gz(rows) });
  for (const e of [fx.ERIN, fx.ED, fx.SUPER]) forgetNoAccess(e);
  return env;
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
const head = () => env.db.read("terms/t1/runs/r1").headVersionId;
const versionDoc = (id) => env.db.read(`terms/t1/runs/r1/versions/${id}`);
const rowsOf = (id) => ungz(versionDoc(id).assignments);
const unplacedOf = (id) => ungz(versionDoc(id).unplaced);
const rowOf = (id, student, course) => rowsOf(id).find((a) => a[0] === student && a[1] === course) ?? null;
const versionCount = () => env.db.list("terms/t1/runs/r1/versions").length;

/** Ask for a plan as `email` on the head version, then apply it through the versions route as the drawer does. */
async function applyPlan(email, request) {
  const asked = await call(R.ask, "POST", { email, body: { request, termId: "t1", runId: "r1", versionId: head() } });
  assert.equal(asked.status, 200, asked.text);
  const plan = asked.json.plan;
  assert.ok(plan?.rows.length, `${request}: ${asked.json.answer}`);
  const r = await call(R.versions, "POST", {
    email,
    params: r1,
    body: {
      kind: "batch",
      baseVersionId: plan.baseVersionId,
      reason: `Ask: ${request}`,
      actions: plan.rows.flatMap((x) => x.actions),
      via: "ask",
      plan: { id: plan.id, request, intents: plan.intents },
      citations: plan.rows.flatMap((x) => x.citations),
    },
  });
  assert.equal(r.status, 201, r.text);
  return { plan, version: r.json.version };
}
/** A move by hand (Review's move panel): the one pair changes, everything else is as the head has it. */
async function moveByHand(email, student, course, to) {
  const h = head();
  const assignments = rowsOf(h).map((a) => (a[0] === student && a[1] === course ? [a[0], a[1], to, a[3]] : a));
  const r = await call(R.versions, "POST", {
    email,
    params: r1,
    body: { kind: "move", baseVersionId: h, reason: "moved by hand", assignments, unplaced: unplacedOf(h), summary: fx.SUMMARY, change: { student, course } },
  });
  assert.equal(r.status, 201, r.text);
  return r.json.version;
}
const undo = (email, versionId, extra = {}) => call(R.revert, "POST", { email, params: t1, body: { versionId, ...extra } });
/** An Ask version with hand-made actions (a chain of moves, a swap, a lock), as one saved before round 2 could be.
 *  Round 2 (2026-10-31): POST …/versions now refuses an Ask Apply whose actions are not its plan's rows (store.ts
 *  checkAskPlan), so this helper writes the version through the store as such an older version was written (it used
 *  the route with a made-up plan id and no intents, which the route now refuses; see the round 2 test below). */
async function applyActions(email, request, actions) {
  const { createVersion } = await import("./store.ts");
  const user = { uid: `uid-${email}`, email, role: "editor", advisor: null, advisorExpiredAt: null };
  const term = { id: "t1", ...env.db.read("terms/t1") };
  const r = await createVersion(user, term, "r1", { kind: "batch", baseVersionId: head(), reason: `Ask: ${request}`, actions }, { via: "ask", askPlan: { id: "0123456789abcdef", request, intents: [] } });
  return r.version;
}
/** A plain batch (Review's own), not from Ask. */
async function plainBatch(email, actions) {
  const r = await call(R.versions, "POST", { email, params: r1, body: { kind: "batch", baseVersionId: head(), reason: "by hand", actions } });
  assert.equal(r.status, 201, r.text);
  return r.json.version;
}
/** Something unrelated changes (a lock on another student's course), so the plan is no longer the latest version. */
async function unrelated(email = fx.ERIN) {
  const r = await call(R.versions, "POST", { email, params: r1, body: { kind: "lock", baseVersionId: head(), reason: "lock", change: { student: "x00000101", course: "93-801" } } });
  assert.equal(r.status, 201, r.text);
  return r.json.version;
}
/** Review's Undo last change on the latest version. */
const undoLast = (email) => call(R.versions, "POST", { email, params: r1, body: { kind: "undo", baseVersionId: head(), reason: "Undo last change" } });
const loadOf = (id, key) => rowsOf(id).filter((a) => a[2] === key).length;
const history = async (email = fx.ED) => {
  const r = await call(R.changes, "GET", { email, params: t1, path: "/api/terms/t1/changes?history=1" });
  assert.equal(r.status, 200, r.text);
  return r.json;
};

// ---------- apply records what Ask did ----------
test("Apply stores via and the plan on the version, puts the plan in the chain entry, and audits ask_change_applied with the rows", async () => {
  fresh();
  const { plan, version: v2 } = await applyPlan(fx.ED, "move every student in 95-703 B to D");
  assert.equal(plan.rows.length, 3, "x00000003, x00000004 and x00000102 leave B for D");
  assert.equal(v2.via, "ask");
  assert.deepEqual(v2.plan, { id: plan.id, request: "move every student in 95-703 B to D", intents: plan.intents });
  assert.equal(v2.changes.length, 3);
  assert.equal(versionDoc(v2.id).via, "ask");
  assert.equal(versionDoc(v2.id).plan.id, plan.id);
  const entry = chain(env).at(-1);
  assert.equal(entry.type, "schedule.batch", "the chain type stays the kind's");
  assert.deepEqual([entry.details.via, entry.details.plan], ["ask", { id: plan.id, request: "move every student in 95-703 B to D" }]);
  const audit = env.db.list("terms/t1/audit");
  const summary = audit.find((e) => e.action === "ask_change_applied");
  assert.ok(summary, "the summary event is an Ask change");
  assert.equal(summary.meta.changes.length, 3);
  assert.equal(summary.meta.planId, plan.id);
  assert.equal(audit.filter((e) => e.action === "batch").length, 0, "not a plain batch");
  assert.equal(audit.filter((e) => e.action === "move" && e.meta.batch).length, 3, "the rows keep their kinds");
  // a batch that says via "ask" without a plan is refused; a plain batch (Review's drop, the move panel) still passes
  const bad = await call(R.versions, "POST", { email: fx.ED, params: r1, body: { kind: "batch", baseVersionId: head(), reason: "x", actions: [{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 B" }], via: "ask" } });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /malformed/);
  const plain = await call(R.versions, "POST", { email: fx.ED, params: r1, body: { kind: "batch", baseVersionId: head(), reason: "drop 95-891 requirement", actions: [{ kind: "drop", andrewId: "x00000003", course: "95-891" }] } });
  assert.equal(plain.status, 201, plain.text);
  assert.equal(plain.json.version.via, undefined);
  assert.ok(env.db.list("terms/t1/audit").some((e) => e.action === "batch"), "a plain batch stays 'batch'");
});

// ---------- undo later ----------
test("undo later: the rows still as the plan left them go back as ONE version, the row the admin moved since is named and left, locks equal the parent's", async () => {
  fresh();
  const { version: v2 } = await applyPlan(fx.ED, "move every student in 95-703 B to D");
  assert.deepEqual(rowOf(v2.id, "x00000004", "95-703"), ["x00000004", "95-703", "95-703 D", true], "a move keeps the lock the row had");
  assert.deepEqual(rowOf(v2.id, "x00000003", "95-703"), ["x00000003", "95-703", "95-703 D", false]);
  // the admin moves one of those rows by hand afterwards
  const v3 = await moveByHand(fx.ERIN, "x00000003", "95-703", "95-703 C");
  assert.equal(head(), v3.id);
  const before = versionCount();
  const r = await undo(fx.ED, v2.id);
  assert.equal(r.status, 201, r.text);
  assert.equal(versionCount(), before + 1, "one version");
  assert.deepEqual([r.json.reverted, r.json.alreadyBack, r.json.left.length], [2, 0, 1]);
  assert.deepEqual(r.json.left[0], { student: "x00000003", course: "95-703", reason: "changed since by Erin" });
  assert.equal(r.json.runId, "r1");
  const v4 = versionDoc(r.json.versionId);
  assert.equal(head(), r.json.versionId);
  assert.deepEqual([v4.kind, v4.via, v4.revertOf, v4.number, v4.parentVersionId], ["batch", "ask", v2.id, 4, v3.id]);
  assert.equal(v4.reason, "Undo Ask v2: move every student in 95-703 B to D");
  assert.equal(v4.undoTargetId, v3.id, "Review's Undo last change can undo the undo");
  assert.deepEqual(v4.changes.map((c) => [c.kind, c.student, c.from, c.to]).sort(), [
    ["move", "x00000004", "95-703 D", "95-703 B"],
    ["move", "x00000102", "95-703 D", "95-703 B"],
  ]);
  // the rows: back where they were with the flags of the version before the plan; the admin's row untouched
  assert.deepEqual(rowOf(r.json.versionId, "x00000004", "95-703"), ["x00000004", "95-703", "95-703 B", true], "locked before the plan: locked again");
  assert.deepEqual(rowOf(r.json.versionId, "x00000102", "95-703"), ["x00000102", "95-703", "95-703 B", false], "unlocked before the plan: unlocked again");
  assert.deepEqual(rowOf(r.json.versionId, "x00000003", "95-703"), ["x00000003", "95-703", "95-703 C", false], "the admin's later move stays");
  // the chain and the audit
  const entry = chain(env).at(-1);
  assert.equal(entry.type, "schedule.ask_undone");
  assert.deepEqual([entry.details.via, entry.details.revertOf, entry.details.kind, entry.details.changes.length], ["ask", v2.id, "batch", 2]);
  assertChainOk(env);
  const undone = env.db.list("terms/t1/audit").find((e) => e.action === "ask_change_undone");
  assert.ok(undone);
  assert.deepEqual([undone.meta.changes.length, undone.meta.revertOf, undone.reason], [2, v2.id, "Undo Ask v2: move every student in 95-703 B to D"]);
  // "What Ask did": the undo names what it undid, the apply is marked undone and no longer revertible
  const h = await history();
  assert.equal(h.canEdit, true);
  assert.deepEqual(
    h.items.map((i) => [i.number, i.kind, i.rows, i.undoneBy, i.revertible]),
    [
      [4, "undo", 2, null, false],
      [2, "apply", 3, r.json.versionId, false],
    ],
  );
  assert.equal(h.items[1].request, "move every student in 95-703 B to D");
  assert.equal(h.items[0].request, "Undo Ask v2: move every student in 95-703 B to D");
  assert.equal(h.items[1].actor, fx.ED);
  // undoing it again: every row is back or changed since
  const again = await undo(fx.ED, v2.id);
  assert.equal(again.status, 409);
  assert.equal(again.json.error, E.ASK_UNDO_NOTHING);
  // Review's Undo last change undoes the undo: the schedule is as the admin left it (v3)
  const back = await call(R.versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "undo", baseVersionId: head(), reason: "Undo last change" } });
  assert.equal(back.status, 201, back.text);
  assert.deepEqual(rowsOf(head()).sort(), rowsOf(v3.id).sort());
});

test("the plan is still the latest version: the same one-version undo, and Review's Undo last change brings the plan back", async () => {
  fresh();
  const { version: v2 } = await applyPlan(fx.ED, "move every student in 95-703 B to D");
  const r = await undo(fx.ERIN, v2.id);
  assert.equal(r.status, 201, r.text);
  assert.deepEqual([r.json.reverted, r.json.alreadyBack, r.json.left], [3, 0, []]);
  const v3 = versionDoc(r.json.versionId);
  assert.deepEqual([v3.kind, v3.via, v3.revertOf, v3.undoTargetId], ["batch", "ask", v2.id, v2.id]);
  assert.deepEqual(rowsOf(r.json.versionId).sort(), rowsOf("v1").sort(), "exactly the state before the plan, locks included");
  assert.equal(chain(env).at(-1).type, "schedule.ask_undone");
  const h = await history(fx.ERIN);
  assert.deepEqual(
    h.items.map((i) => [i.number, i.kind, i.rows, i.undoneBy]),
    [
      [3, "undo", 3, null],
      [2, "apply", 3, r.json.versionId],
    ],
  );
  // the undo of the undo: the plan's rows come back, nothing older is touched (review finding: it used to undo v1's own change)
  const back = await undoLast(fx.ED);
  assert.equal(back.status, 201, back.text);
  assert.deepEqual(rowsOf(head()).sort(), rowsOf(v2.id).sort());
});

test("every row changed since: 409 with the plain sentence, nothing written", async () => {
  fresh();
  const { version: v2 } = await applyPlan(fx.ED, "move x00000003 95-703 to D");
  await moveByHand(fx.ERIN, "x00000003", "95-703", "95-703 C");
  const before = versionCount();
  const r = await undo(fx.ED, v2.id);
  assert.equal(r.status, 409);
  assert.equal(r.json.error, E.ASK_UNDO_NOTHING);
  assert.equal(versionCount(), before);
  // a version that is not an Ask change is not undone here (Review's Undo last change and History's Restore cover it);
  // one that isn't in the run any more says so
  const notAsk = await undo(fx.ERIN, "v1");
  assert.equal(notAsk.status, 409);
  assert.equal(notAsk.json.error, E.ASK_UNDO_NOT_ASK);
  const gone = await undo(fx.ED, "nosuchversion");
  assert.equal(gone.status, 404);
  assert.equal(gone.json.error, E.ASK_UNDO_NOT_IN_RUN);
});

test("the seat is gone: the row stays unless the person confirms going over the max; a partial undo names it", async () => {
  fresh();
  // x00000003 leaves B (3/3 → 2/3) for D; then the admin fills B again by hand (x00000001 from A)
  const { version: v2 } = await applyPlan(fx.ED, "move x00000003 95-703 to D");
  await moveByHand(fx.ERIN, "x00000001", "95-703", "95-703 B");
  const before = versionCount();
  const refused = await undo(fx.ED, v2.id);
  assert.equal(refused.status, 409, refused.text);
  assert.equal(refused.json.error, E.askUndoOverMax(["95-703 B would hold 4 of 3"]));
  assert.match(refused.json.error, /over the max/);
  // policy G (2026-11-05, AI-layer audit): the 409 names the keys to confirm, as a save's 400 does, and only those keys
  // sent back confirm; a blanket `true` confirms nothing
  assert.deepEqual([refused.json.code, refused.json.pushed], ["over_capacity", ["95-703 B"]]);
  assert.equal(versionCount(), before);
  const blanket = await undo(fx.ED, v2.id, { confirmOverCapacity: true });
  assert.equal(blanket.status, 409, blanket.text);
  assert.deepEqual([blanket.json.code, blanket.json.pushed], ["over_capacity", ["95-703 B"]]);
  const otherKey = await undo(fx.ED, v2.id, { confirmOverCapacity: ["95-703 A"] });
  assert.equal(otherKey.status, 409, "a key the person was not shown confirms nothing");
  assert.equal(versionCount(), before);
  const confirmed = await undo(fx.ED, v2.id, { confirmOverCapacity: refused.json.pushed });
  assert.equal(confirmed.status, 201, confirmed.text);
  assert.deepEqual([confirmed.json.reverted, confirmed.json.left], [1, []]);
  assert.deepEqual(rowOf(head(), "x00000003", "95-703"), ["x00000003", "95-703", "95-703 B", false]);
  assert.deepEqual(env.db.list("terms/t1/audit").find((e) => e.action === "ask_change_undone").meta.overCapacityConfirmed, ["95-703 B 4/3"]);
  // a two-row plan where one row's seat is gone: nothing is written until the person says to go over the max, then both
  // rows go back (review finding: a partial undo used to drop the full row without asking, and it couldn't be retried)
  fresh();
  const { version: w2 } = await applyPlan(fx.ED, "move every BIDA student in 95-703 B to D");
  assert.equal(w2.changes.length, 2, "x00000003 and x00000004");
  await moveByHand(fx.ERIN, "x00000001", "95-703", "95-703 B"); // B: x00000102 + x00000001 = 2/3, one seat left
  const count = versionCount();
  const asked = await undo(fx.ED, w2.id);
  assert.equal(asked.status, 409, asked.text);
  assert.equal(asked.json.error, E.askUndoOverMax(["95-703 B would hold 4 of 3"]));
  assert.equal(versionCount(), count);
  const both = await undo(fx.ED, w2.id, { confirmOverCapacity: asked.json.pushed });
  assert.equal(both.status, 201, both.text);
  assert.deepEqual([both.json.reverted, both.json.left], [2, []]);
  assert.deepEqual(rowOf(head(), "x00000003", "95-703"), ["x00000003", "95-703", "95-703 B", false]);
  assert.deepEqual(rowOf(head(), "x00000004", "95-703"), ["x00000004", "95-703", "95-703 B", true], "back as the version before the plan had it, lock and all");
});

// ---------- the review's findings (round 8 code review) ----------
test("a later change that put the row back as the plan left it stays: a second undo, or a move away and back, is not overwritten", async () => {
  fresh();
  const v2 = await applyActions(fx.ED, "move x3 to D", [{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 D" }]);
  await unrelated();
  const first = await undo(fx.ERIN, v2.id); // the admin undoes it from Review
  assert.equal(first.status, 201, first.text);
  await moveByHand(fx.ERIN, "x00000003", "95-703", "95-703 D"); // then decides D was right after all
  const count = versionCount();
  const second = await undo(fx.ED, v2.id); // the editor's drawer card still showed Undo
  assert.equal(second.status, 409, second.text);
  assert.equal(second.json.error, E.ASK_UNDO_NOTHING);
  assert.equal(versionCount(), count);
  assert.deepEqual(rowOf(head(), "x00000003", "95-703"), ["x00000003", "95-703", "95-703 D", false], "the admin's move stays");
  // moved away and back by hand, no undo in between
  fresh();
  const w2 = await applyActions(fx.ED, "move x3 to D", [{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 D" }]);
  await moveByHand(fx.ERIN, "x00000003", "95-703", "95-703 C");
  await moveByHand(fx.ERIN, "x00000003", "95-703", "95-703 D");
  const r = await undo(fx.ED, w2.id);
  assert.equal(r.status, 409, r.text);
  assert.deepEqual(rowOf(head(), "x00000003", "95-703"), ["x00000003", "95-703", "95-703 D", false]);
});

test("seats are judged on the final state: a chain of moves, a swap and a lock-only row all come back with no false 'over the max'", async () => {
  fresh();
  // B is 3/3: x3 leaves B for D, then x1 takes x3's seat in B (A -> B). Undo: x1 back to A frees the seat x3 returns to.
  const v2 = await applyActions(fx.ED, "move x3 to D and x1 to B", [
    { kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 D" },
    { kind: "move", andrewId: "x00000001", course: "95-703", to: "95-703 B" },
  ]);
  await unrelated();
  const chained = await undo(fx.ED, v2.id);
  assert.equal(chained.status, 201, chained.text);
  assert.deepEqual([chained.json.reverted, chained.json.left], [2, []]);
  for (const key of ["95-703 A", "95-703 B", "95-703 D"]) assert.equal(loadOf(head(), key), loadOf("v1", key), key);
  // a swap between two full sections
  fresh();
  const s2 = await applyActions(fx.ED, "swap x1 and x3", [{ kind: "swap", andrewId: "x00000001", otherAndrewId: "x00000003", course: "95-703" }]);
  await unrelated();
  const swapped = await undo(fx.ED, s2.id);
  assert.equal(swapped.status, 201, swapped.text);
  assert.equal(swapped.json.reverted, 2);
  assert.deepEqual(rowOf(head(), "x00000001", "95-703")[2], rowOf("v1", "x00000001", "95-703")[2]);
  // a lock-only row in a full section: the student never left it
  fresh();
  const l2 = await applyActions(fx.ED, "lock x3", [{ kind: "lock", andrewId: "x00000003", course: "95-703" }]);
  await unrelated();
  const unlocked = await undo(fx.ED, l2.id);
  assert.equal(unlocked.status, 201, unlocked.text);
  assert.deepEqual(rowOf(head(), "x00000003", "95-703"), rowOf("v1", "x00000003", "95-703"), "back unlocked, same section");
});

test("nothing can go back for a reason other than 'changed since': the 409 names the rows and why", async () => {
  fresh();
  const ds = ungz(env.db.read("terms/t1/datasets/ds1").blob);
  ds.sections.push({ course: "95-891", section: "B", title: "Python", units: 12, mini: "F", meetings: [{ days: "MW", start: 780, end: 860 }], capacity: 10, enrolled: 0 });
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds) });
  const v2 = await applyActions(fx.ED, "move x3 to D", [{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 D" }]);
  // the admin puts x3's 95-891 at MW 13:00, the time 95-703 B meets; x3's 95-703 row is untouched
  await plainBatch(fx.ERIN, [{ kind: "place", andrewId: "x00000003", course: "95-891", to: "95-891 B" }]);
  const r = await undo(fx.ED, v2.id);
  assert.equal(r.status, 409, r.text);
  assert.match(r.json.error, /^Nothing to undo: x00000003 95-703: clashes with 95-891 B now\.$/);
});

test("only Ask's own changes are undone here: a plain batch and an undo are refused, and nothing is recorded as an Ask undo", async () => {
  fresh();
  const plain = await plainBatch(fx.ERIN, [{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 D" }]);
  await unrelated(fx.ED);
  const count = versionCount();
  const notAsk = await undo(fx.ERIN, plain.id);
  assert.equal(notAsk.status, 409, notAsk.text);
  assert.equal(notAsk.json.error, E.ASK_UNDO_NOT_ASK);
  const v4 = await applyActions(fx.ED, "move x4 to D", [{ kind: "move", andrewId: "x00000004", course: "95-703", to: "95-703 D" }]);
  const undone = await undo(fx.ED, v4.id);
  assert.equal(undone.status, 201, undone.text);
  const again = await undo(fx.ED, undone.json.versionId);
  assert.equal(again.status, 409, again.text);
  assert.equal(again.json.error, E.ASK_UNDO_IS_UNDO);
  assert.equal(versionCount(), count + 2, "the apply and its undo only");
  assert.equal(env.db.list("terms/t1/audit").filter((e) => e.action === "ask_change_undone").length, 1);
});

test("a placement the plan made goes back to unplaced with the old reason; already-back rows are counted", async () => {
  fresh();
  const { version: v2 } = await applyPlan(fx.ED, "put x00000004 in 95-891 A");
  assert.deepEqual(rowOf(v2.id, "x00000004", "95-891"), ["x00000004", "95-891", "95-891 A", true]);
  // something else changes in between (another student), so the plan is no longer the head
  await moveByHand(fx.ERIN, "x00000102", "95-703", "95-703 D");
  const r = await undo(fx.ED, v2.id);
  assert.equal(r.status, 201, r.text);
  assert.deepEqual([r.json.reverted, r.json.alreadyBack, r.json.left], [1, 0, []]);
  assert.equal(rowOf(head(), "x00000004", "95-891"), null);
  assert.deepEqual(unplacedOf(head()).find((u) => u[0] === "x00000004"), ["x00000004", "95-891", "no seat"], "the parent's unplaced row, reason included");
  assert.deepEqual(versionDoc(head()).changes, [{ kind: "drop", student: "x00000004", course: "95-891", from: "95-891 A", to: null }]);
  // the editor already put that row back by hand before the undo: counted, not refused, when another row still goes back
  fresh();
  const { version: w2 } = await applyPlan(fx.ED, "move every BIDA student in 95-703 B to D");
  await moveByHand(fx.ERIN, "x00000003", "95-703", "95-703 B"); // back by hand
  const two = await undo(fx.ED, w2.id);
  assert.equal(two.status, 201, two.text);
  assert.deepEqual([two.json.reverted, two.json.alreadyBack, two.json.left], [1, 1, []]);
});

test("a viewer can't undo; the list shows revertible false for a read-only caller and for an undone plan", async () => {
  fresh();
  env.seed("access/vera@school.edu", { role: "viewer", download: true, name: null, addedBy: fx.SUPER, addedAt: fx.past(5), updatedBy: fx.SUPER, updatedAt: fx.past(5) });
  env.seed("workspaces/ws1/members/vera@school.edu", { role: "editor", invitedBy: fx.ERIN, createdAt: fx.past(5) });
  env.seed("users/vera@school.edu", { personalWorkspaceId: null, workspaceIds: ["ws1"], createdAt: fx.past(5), updatedAt: fx.past(5) });
  forgetNoAccess("vera@school.edu");
  const { version: v2 } = await applyPlan(fx.ED, "move x00000003 95-703 to D");
  assert.equal((await undo("vera@school.edu", v2.id)).status, 403);
  const viewer = await history("vera@school.edu");
  assert.deepEqual([viewer.canEdit, viewer.items.map((i) => i.revertible)], [false, [false]]);
  const editor = await history(fx.ED);
  assert.deepEqual(editor.items.map((i) => [i.kind, i.revertible, i.undoneBy]), [["apply", true, null]]);
  // the plain Ask changes list (round 5) still answers without the flag
  const own = await call(R.changes, "GET", { email: fx.ED, params: t1 });
  assert.equal(own.status, 200);
  assert.ok(Array.isArray(own.json.changes));
});

test("a switch (drop a course, place its alternative) comes back as both rows, the dropped course with its lock", async () => {
  fresh();
  // the admin locks x00000001's 95-891 A first: the undo must give it back locked
  const lock = await call(R.versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "lock", baseVersionId: head(), reason: "lock", change: { student: "x00000001", course: "95-891" } } });
  assert.equal(lock.status, 201, lock.text);
  const v3 = await applyActions(fx.ED, "switch x1 from 95-891 to 93-801 A", [
    { kind: "drop", andrewId: "x00000001", course: "95-891" },
    { kind: "place", andrewId: "x00000001", course: "93-801", to: "93-801 A" },
  ]);
  assert.deepEqual(v3.changes.map((c) => [c.kind, c.course]).sort(), [["drop", "95-891"], ["place", "93-801"]]);
  await unrelated();
  const r = await undo(fx.ED, v3.id);
  assert.equal(r.status, 201, r.text);
  assert.deepEqual([r.json.reverted, r.json.left], [2, []]);
  // round 9 (QA D10): the rows are worked in seat order (the alternative leaves first) but listed in the plan's order
  assert.deepEqual(versionDoc(head()).changes.map((c) => [c.kind, c.course]), [["place", "95-891"], ["drop", "93-801"]]);
  assert.deepEqual(rowOf(head(), "x00000001", "95-891"), ["x00000001", "95-891", "95-891 A", true], "back, locked as before the plan");
  assert.equal(rowOf(head(), "x00000001", "93-801"), null, "the alternative is gone");
  assert.equal(unplacedOf(head()).some((u) => u[0] === "x00000001"), false);
});

test("an ID list longer than one plan can record is refused in plain words, never made into a plan that can't be applied", async () => {
  fresh();
  const ds = ungz(env.db.read("terms/t1/datasets/ds1").blob);
  const ids = Array.from({ length: 51 }, (_, i) => `y${String(i + 1).padStart(7, "0")}`);
  for (const id of ids) ds.students.push({ andrewId: id, program: "BIDA", name: `Student ${id}` });
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds) });
  const asked = await call(R.ask, "POST", { email: fx.ED, body: { request: `move ${ids.join(", ")} to 95-703 D`, termId: "t1", runId: "r1", versionId: head() } });
  assert.equal(asked.status, 200, asked.text);
  assert.equal(asked.json.plan, null);
  assert.equal(asked.json.answer, (await import("./ask-plan.ts")).idListTooLong(51));
});

test("issue #114: the seat gone is the room's: the 409 names the pair and the partner (\"would hold 39 of 38, shared with 95-999 A\")", async () => {
  fresh();
  // 95-703 B gets 5 seats of its own and shares HBH 1206 with 95-999 A (33 seats, 35 in): the pair is 38 / 38
  const ds = ungz(env.db.read("terms/t1/datasets/ds1").blob);
  const b = ds.sections.find((x) => x.course === "95-703" && x.section === "B");
  Object.assign(b, { capacity: 5, room: "HBH 1206" });
  ds.sections.push({ course: "95-999", section: "A", title: "Partner", units: 12, mini: "F", meetings: b.meetings, capacity: 33, enrolled: 35, room: "HBH 1206" });
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds) });
  const { version: v2 } = await applyPlan(fx.ED, "move x00000003 95-703 to D"); // the pair 37 / 38
  await moveByHand(fx.ERIN, "x00000001", "95-703", "95-703 B"); // back to 38 / 38; B alone 3 / 5
  const refused = await undo(fx.ED, v2.id);
  assert.equal(refused.status, 409, refused.text);
  assert.equal(refused.json.error, E.askUndoOverMax(["95-703 B would hold 39 of 38, shared with 95-999 A in HBH 1206 (room seats unknown)"]));
  assert.deepEqual(refused.json.pushed, ["95-703 B"], "the key named is the section's, as createVersion's own refusal names it");
  const confirmed = await undo(fx.ED, v2.id, { confirmOverCapacity: refused.json.pushed });
  assert.equal(confirmed.status, 201, confirmed.text);
});

test("2026-10-30: 'verify the changes' checks the newest Ask change row by row; typed undo names what is still in effect", async () => {
  fresh();
  const ask = async (request, email = fx.ED) => {
    const r = await call(R.ask, "POST", { email, body: { request, termId: "t1", runId: "r1", versionId: head() } });
    assert.equal(r.status, 200, r.text);
    return r.json;
  };
  assert.match((await ask("did the changes go through?")).answer, /^No Ask change on the working run yet\./);
  const { version: v2 } = await applyPlan(fx.ED, "move every student in 95-703 B to D");
  const ok = await ask("verify and let me know if the changes have actually been implemented");
  assert.deepEqual([ok.source, ok.plan], ["rules", null]);
  assert.equal(ok.answer, `Version 2 (Ask: "move every student in 95-703 B to D", 3 rows) is in effect: all 3 rows are as it left them in the working run's latest version (v2).`);
  // a row moved by hand since: named, the others counted
  const v3 = await moveByHand(fx.ERIN, "x00000003", "95-703", "95-703 C");
  const part = await ask("were my edits saved?");
  assert.equal(part.answer, `Version 2 (Ask: "move every student in 95-703 B to D", 3 rows): 2 of 3 rows are as it left them in the working run's latest version (v${v3.number}); changed since: x00000003 · 95-703 now 95-703 C.`);
  // typed undo (2026-10-31): the newest Ask change is offered with its Undo button; the words alone change nothing
  const before = versionCount();
  for (const q of ["undo that change", "undo the most recent change"]) {
    const typed = await ask(q);
    assert.equal(typed.answer, P.undoOffer(2, "move every student in 95-703 B to D", 3), q);
    assert.deepEqual(typed.undo, { versionId: v2.id, versionNumber: 2, rows: 3 }, q);
  }
  assert.equal(versionCount(), before, "typing never changes anything");
  // undone: said so with the version that undid it; then nothing is left to undo
  const r = await undo(fx.ED, v2.id);
  assert.equal(r.status, 201, r.text);
  assert.equal((await ask("did the changes go through?")).answer, `Version 2 (Ask: "move every student in 95-703 B to D", 3 rows) was undone as version ${r.json.versionNumber}.`);
  const none = await ask("undo");
  assert.equal(none.answer, P.UNDO_NOTHING);
  assert.equal(none.undo, undefined);
});
