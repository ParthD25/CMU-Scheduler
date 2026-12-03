// node --test src/lib/store-batch-reason.test.mjs — 2026-11-19 (review of #143, LOW 5): a batch a person saves by hand
// (Review's room fix, its swap with another student, a dropped requirement: POST …/versions kind "batch" with no
// `via`) keeps the person's own reason on the version and on the summary row History shows, trimmed and cut at 300
// characters. Only a plan applied from Ask (`via: "ask"`) reads "via assistant: …" / "N changes via assistant".
// meta.viaAssistant is left as it was on both (advisor-activity.ts reads it). Through the REAL versions route on the
// in-memory Firestore (test-firestore.mjs). Synthetic ids only.
//   95-703 A: MW 9:00. 95-703 B: MW 13:00. 95-703 C: TR 9:00, max 1, empty.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { roomFixActions } = await import("./room-fix.ts");

const versions = await import(new URL("../app/api/terms/[termId]/runs/[runId]/versions/route.ts", import.meta.url).href);
const askRoute = await import(new URL("../app/api/assistant/ask/route.ts", import.meta.url).href);
const r1 = { termId: "t1", runId: "r1" };

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  for (const e of [fx.ERIN, fx.ED, fx.SUPER]) forgetNoAccess(e);
}
const head = () => env.db.read("terms/t1/runs/r1").headVersionId;
const versionOf = (id) => env.db.read(`terms/t1/runs/r1/versions/${id}`);
/** The audit rows a version wrote: its summary row first, then one per change. */
const rowsFor = (versionId) => {
  const rows = env.db.list("terms/t1/audit").filter((e) => e.versionId === versionId);
  return { summary: rows.filter((e) => !e.meta?.batch), each: rows.filter((e) => e.meta?.batch === true) };
};
/** Review's room fix for one student (room-fix.ts roomFixActions): a move and its lock. */
const fixActions = (andrewId, to) => roomFixActions([{ andrewId, course: "95-703", to }]);
const handBatch = (body) => fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "batch", baseVersionId: head(), ...body } }, env);

test("a hand batch keeps the person's own reason on the version and on History's summary row", async () => {
  fresh();
  const reason = "move 1 student out of HBH 1002 (past its seats)";
  const r = await handBatch({ reason, actions: fixActions("x00000101", "95-703 C") });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.version.reason, reason);
  const v = versionOf(head());
  assert.equal(v.reason, reason, "the version: the words Review sent, with no 'via assistant:' in front");
  assert.equal(v.via, undefined, "not an Ask version");
  const { summary, each } = rowsFor(head());
  assert.deepEqual(summary.map((e) => [e.action, e.reason]), [["batch", reason]], "the summary row says the reason, not '2 changes via assistant'");
  assert.deepEqual(each.map((e) => [e.action, e.student, e.reason]).sort(), [["lock", "x00000101", reason], ["move", "x00000101", reason]]);
  // left as it was: advisor-activity.ts tells staff from advisor changes by this flag
  assert.equal(summary[0].meta.viaAssistant, true);
  assert.equal(summary[0].meta.actions, 2);
  assert.ok(each.every((e) => e.meta.viaAssistant === true));
});

test("a hand batch's reason is trimmed and cut at 300 characters; with none, the summary row counts the changes", async () => {
  fresh();
  const long = `  ${"swap two students, as their advisor asked. ".repeat(10)}  `; // 440 characters and the spaces around
  const cut = await handBatch({ reason: long, actions: fixActions("x00000101", "95-703 C") });
  assert.equal(cut.status, 201, cut.text);
  assert.equal(versionOf(head()).reason, long.trim().slice(0, 300));
  assert.equal(versionOf(head()).reason.length, 300);
  assert.equal(rowsFor(head()).summary[0].reason, long.trim().slice(0, 300));
  // no reason sent (the pages always send one): nothing is made up for the version, and the row says how many changes
  for (const [body, words] of [
    [{ actions: [{ kind: "lock", andrewId: "x00000001", course: "95-703" }] }, "1 change"],
    [{ reason: "   ", actions: [{ kind: "lock", andrewId: "x00000002", course: "95-703" }, { kind: "lock", andrewId: "x00000003", course: "95-703" }] }, "2 changes"],
  ]) {
    const r = await handBatch(body);
    assert.equal(r.status, 201, r.text);
    assert.equal(versionOf(head()).reason, "");
    assert.equal(rowsFor(head()).summary[0].reason, words);
  }
});

test("a plan applied from Ask keeps Ask's wording", async () => {
  fresh();
  const request = "move x00000102 95-703 to C";
  const asked = await fx.call(askRoute, "POST", { email: fx.ERIN, body: { request, termId: "t1", runId: "r1", versionId: head() } }, env);
  assert.equal(asked.status, 200, asked.text);
  const plan = asked.json.plan;
  assert.equal(plan.rows.length, 1, asked.text);
  const applied = await handBatch({ baseVersionId: plan.baseVersionId, reason: `Ask: ${request}`, actions: plan.rows.flatMap((x) => x.actions), via: "ask", plan: { id: plan.id, request, intents: plan.intents } });
  assert.equal(applied.status, 201, applied.text);
  const v = versionOf(head());
  assert.equal(v.reason, `via assistant: Ask: ${request}`);
  assert.equal(v.via, "ask");
  const { summary } = rowsFor(head());
  const n = summary[0].meta.actions;
  assert.deepEqual(summary.map((e) => [e.action, e.reason, e.meta.viaAssistant]), [["ask_change_applied", `${n} change${n === 1 ? "" : "s"} via assistant`, true]]);
});

// 2026-11-19 (review of #157): the 'moved back' note is added per attempt. Firestore runs the save's callback again
// after an aborted commit; the note used to be added to a variable outside it, so a retried save said it twice, on the
// version, the chain entry and every audit row.
test("a hand batch that moves a student back says 'moved back' once, even when the save is tried twice", async () => {
  fresh();
  const out = await handBatch({ reason: "detour", actions: fixActions("x00000102", "95-703 C") });
  assert.equal(out.status, 201, out.text);
  assert.equal(versionOf(head()).reason, "detour", "no note on the way out");
  env.db._abortOnce = async () => {}; // the first attempt is lost, as when another save commits in between
  const back = await handBatch({ reason: "detour back", actions: fixActions("x00000102", "95-703 B") });
  assert.equal(back.status, 201, back.text);
  assert.equal(env.db._abortOnce, null, "the save ran twice");
  const once = "detour back; moved back; lock cleared";
  assert.equal(back.json.version.reason, once);
  assert.equal(versionOf(head()).reason, once);
  const { summary, each } = rowsFor(head());
  assert.deepEqual(summary.map((e) => e.reason), [once]);
  assert.ok(each.length > 0 && each.every((e) => e.reason === once), JSON.stringify(each.map((e) => e.reason)));
  const details = env.db.list("audit_chain").find((e) => e.target?.versionId === head())?.details;
  assert.equal(details.reason, once, "the chain entry too");
});

test("a hand batch sent with no reason that moves a student back counts the changes, then the note", async () => {
  fresh();
  assert.equal((await handBatch({ reason: "detour", actions: fixActions("x00000102", "95-703 C") })).status, 201);
  const back = await handBatch({ actions: fixActions("x00000102", "95-703 B") });
  assert.equal(back.status, 201, back.text);
  const n = rowsFor(head()).summary[0].meta.actions;
  assert.equal(rowsFor(head()).summary[0].reason, `${n} change${n === 1 ? "" : "s"}; moved back; lock cleared`);
});
