// node --test src/lib/advisor-access-log.test.mjs — round 9 (QA A1): a Can-edit advisor's direct edit, its revert and a
// change applied from Ask each write an access-log row (advisor_edit / advisor_revert / advisor_ask_change, with the
// workspace, the term and the count) in the SAME transaction as the version, so the owner sees advisor edits on Access
// › Advisors (round 9 review: in workspaces/{ws}/advisor_activity, so they never crowd access_log). REAL route
// handlers on the in-memory Firestore (advisor-fixture.mjs: 95-703 C has one free seat).
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  changes: await route("advisor/terms/[termId]/changes"),
  revert: await route("advisor/terms/[termId]/changes/revert"),
  advisors: await route("access/advisors"),
};

const EDIE = "edie@school.edu"; // BIDA, Can edit
const RHEA = "rhea@school.edu"; // BIDA, Read only
const t1 = { termId: "t1" };

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed(`access/${EDIE}`, fx.advisorDoc(["BIDA"], { access: "edit", download: true }));
  env.seed(`access/${RHEA}`, fx.advisorDoc(["BIDA"], { access: "read", download: false }));
  for (const e of [EDIE, RHEA, fx.ERIN, fx.ED]) forgetNoAccess(e);
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
const head = () => env.db.read("terms/t1/runs/r1").headVersionId;
const edit = (email, body) => call(R.changes, "POST", { email, params: t1, body: { reason: "moves to the afternoon", baseVersionId: head(), ...body } });
// round 9 review: the rows live in the workspace's advisor_activity, never in access_log
const activity = () => env.db.list("workspaces/ws1/advisor_activity").filter((e) => ["advisor_edit", "advisor_revert", "advisor_ask_change"].includes(e.action));
const staffLogActivity = () => env.db.list("access_log").filter((e) => ["advisor_edit", "advisor_revert", "advisor_ask_change"].includes(e.action));

test("QA A1: a direct edit writes one advisor_edit row: workspace, term, count, the version it made", async () => {
  fresh();
  const r = await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" });
  assert.equal(r.status, 201, r.text);
  const rows = activity();
  assert.equal(rows.length, 1);
  const [a] = rows;
  assert.deepEqual(
    [a.action, a.actor, a.email, a.workspaceId, a.terms, a.count, a.programs, a.role, a.previousRole, a.versionId, a.runId],
    ["advisor_edit", EDIE, EDIE, "ws1", ["t1"], 1, ["BIDA"], "advisor", "advisor", r.json.versionId, "r1"],
  );
  assert.ok(!JSON.stringify(a).includes("x0000"), "the row names no student");
  assert.deepEqual(staffLogActivity(), [], "round 9 review: nothing in access_log, so edits never crowd the staff log");
});

test("QA A1: a change applied from Ask writes advisor_ask_change; its undo and a plain revert write advisor_revert", async () => {
  fresh();
  const ask = await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C", via: "ask", citations: ["x00000003 · 95-703 B"] });
  assert.equal(ask.status, 201, ask.text);
  assert.deepEqual(activity().map((e) => e.action), ["advisor_ask_change"]);
  const undo = await call(R.revert, "POST", { email: EDIE, params: t1, body: { versionId: ask.json.versionId } });
  assert.equal(undo.status, 201, undo.text);
  const plain = await edit(EDIE, { student: "x00000004", course: "95-891", to: "95-891 A" });
  assert.equal(plain.status, 201, plain.text);
  const back = await call(R.revert, "POST", { email: EDIE, params: t1, body: { versionId: plain.json.versionId } });
  assert.equal(back.status, 201, back.text);
  const rows = activity();
  assert.deepEqual(rows.map((e) => e.action).sort(), ["advisor_ask_change", "advisor_edit", "advisor_revert", "advisor_revert"]);
  assert.ok(rows.every((e) => e.workspaceId === "ws1" && e.count === 1 && e.terms.length === 1 && e.terms[0] === "t1"));
  const revertRows = rows.filter((e) => e.action === "advisor_revert");
  assert.deepEqual(revertRows.map((e) => e.versionId).sort(), [undo.json.versionId, back.json.versionId].sort());
});

test("QA A1: a refused change writes no row (read only, a full section)", async () => {
  fresh();
  const ro = await edit(RHEA, { student: "x00000003", course: "95-703", to: "95-703 C" });
  assert.equal(ro.status, 403);
  const full = await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 A" });
  assert.equal(full.status, 409);
  assert.deepEqual(activity(), []);
});

test("QA A1: one transaction: when the row can't be written, the version isn't either (and the reverse)", async () => {
  fresh();
  const write = env.db._write;
  env.db._write = function (path, ...rest) {
    if (path.startsWith("workspaces/ws1/advisor_activity/")) throw Object.assign(new Error("UNAVAILABLE"), { code: 14 });
    return write.call(this, path, ...rest);
  };
  try {
    const r = await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" });
    assert.ok(r.status >= 500, r.text);
  } finally {
    env.db._write = write;
  }
  assert.equal(head(), "v1", "the version did not land");
  assert.equal(env.db.list("terms/t1/runs/r1/versions").length, 1);
  assert.deepEqual(activity(), []);
  // and a version write that fails leaves no row behind
  env.db._write = function (path, ...rest) {
    if (path.startsWith("terms/t1/runs/r1/versions/")) throw Object.assign(new Error("UNAVAILABLE"), { code: 14 });
    return write.call(this, path, ...rest);
  };
  try {
    const r = await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" });
    assert.ok(r.status >= 500, r.text);
  } finally {
    env.db._write = write;
  }
  assert.deepEqual(activity(), []);
});

test("QA A1: the staff Access › Advisors log lists the advisor's edit rows for the workspace", async () => {
  fresh();
  const r = await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" });
  assert.equal(r.status, 201, r.text);
  const list = await call(R.advisors, "GET", { email: fx.ERIN });
  assert.equal(list.status, 200, list.text);
  const mine = list.json.log.filter((l) => l.action === "advisor_edit");
  assert.deepEqual(mine.map((l) => [l.email, l.count, l.terms]), [[EDIE, 1, ["t1"]]]);
});
