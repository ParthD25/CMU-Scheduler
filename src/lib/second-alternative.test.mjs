// node --test src/lib/second-alternative.test.mjs — 2026-11-20 (the build plan 3.6: one of, never two), through the
// REAL versions, runs and run routes on the in-memory Firestore (test-firestore.mjs; never a live database):
//   * a hand edit or a hand batch that newly places a student in a second course of an either-or set that applies to
//     them is refused, 400 second_alternative with `pushed` "aid|course|held key", nothing written;
//   * the same change with the held course dropped (a switch) is saved;
//   * a re-import is refused the same way;
//   * an undo and a restore put back an earlier state and are not checked;
//   * Mark final with a student already in two courses is a question (400 second_alternative, `pushed` "aid|a+b"),
//     never a block: saved once `confirmSecondAlternative` names each, and the keys are recorded on schedule.finalized.
// Synthetic ids only. x00000005 (program STAT, which lists 90-707 and 90-711) holds 90-711 A in v1.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const versions = await route("terms/[termId]/runs/[runId]/versions");
const runRoute = await route("terms/[termId]/runs/[runId]");
const runsRoute = await route("terms/[termId]/runs");
const r1 = { termId: "t1", runId: "r1" };
const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));
const ungz = (b) => JSON.parse(gunzipSync(b).toString());
const AID = "x00000005";
const SWITCH = `${AID} already takes 90-711 (90-711 A). 90-707 and 90-711 are one requirement, so a student takes one of them, not two. To switch, drop 90-711 and add 90-707 in one change.`;

function dataset() {
  const ds = fx.dataset();
  const sec = (course, section, days) => ({ course, section, title: course, units: 6, mini: "F", capacity: 10, maxEnrollment: 10, enrolled: 0, meetings: [{ days, start: 600, end: 680 }] });
  ds.sections.push(sec("90-707", "A", "MW"), sec("90-711", "A", "TR"));
  ds.students.push({ andrewId: AID, program: "STAT", name: "Stat Student" });
  ds.programs.push({ name: "STAT", coreCourses: ["90-707", "90-711"], coreUnitTarget: 6, electiveUnits: 0, advisorEmails: "", directorEmails: "" });
  ds.placementGroups = [{ id: "stats", courses: ["90-707", "90-711"], programs: [] }];
  return ds;
}

let env;
let engine;
/** `both`: x00000005 holds 90-707 A and 90-711 A in v1 (a stored state from before the rule). */
function fresh({ both = false } = {}) {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(dataset()) });
  const rows = [...fx.assignments(), [AID, "90-711", "90-711 A", false], ...(both ? [[AID, "90-707", "90-707 A", false]] : [])];
  env.seed("terms/t1/runs/r1/versions/v1", { ...env.db.read("terms/t1/runs/r1/versions/v1"), assignments: gz(rows) });
  for (const e of [fx.ERIN, fx.ED, fx.SUPER]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
  engine?.restore();
  engine = fx.stubEngine();
}
const head = () => env.db.read("terms/t1/runs/r1").headVersionId;
const versionOf = (id) => env.db.read(`terms/t1/runs/r1/versions/${id}`);
const rowsOf = (id) => ungz(versionOf(id).assignments);
const unplacedOf = (id) => ungz(versionOf(id).unplaced);
const post = (body) => fx.call(versions, "POST", { email: fx.ERIN, params: r1, body }, env);
const chainOf = (type) => env.db.list("audit_chain").map((d) => d.data ?? d).filter((e) => e.type === type).map((e) => e.details);

/** Review's add of 90-707 A for x00000005, with the 90-711 row dropped too when `alsoDrop`. */
const add = (alsoDrop = false) => {
  const rows = rowsOf("v1").filter((r) => !(alsoDrop && r[0] === AID && r[1] === "90-711"));
  return post({
    kind: alsoDrop ? "swap" : "add",
    baseVersionId: "v1",
    reason: "by hand",
    assignments: [...rows, [AID, "90-707", "90-707 A", true]],
    unplaced: unplacedOf("v1"),
    summary: fx.SUMMARY,
    change: { student: AID, course: "90-707", ...(alsoDrop ? { alsoDrop: "90-711" } : {}) },
  });
};

test("a hand edit adding a second course of one requirement is refused with the switch; the switch itself saves", async () => {
  fresh();
  const res = await add();
  assert.equal(res.status, 400, res.text);
  assert.deepEqual(res.json, { error: SWITCH, code: "second_alternative", pushed: [`${AID}|90-707|90-711 A`] });
  assert.equal(head(), "v1", "nothing written");
  // a confirmation of any kind waives nothing
  const again = await post({ kind: "add", baseVersionId: "v1", reason: "by hand", assignments: [...rowsOf("v1"), [AID, "90-707", "90-707 A", true]], unplaced: unplacedOf("v1"), summary: fx.SUMMARY, change: { student: AID, course: "90-707" }, confirmOverCapacity: ["90-707 A"], confirmSecondAlternative: [`${AID}|90-707+90-711`] });
  assert.equal(again.status, 400, again.text);
  assert.equal(again.json.code, "second_alternative");
  const switched = await add(true);
  assert.equal(switched.status, 201, switched.text);
  assert.deepEqual(rowsOf(head()).filter((r) => r[0] === AID).map((r) => r[2]), ["90-707 A"]);
});

test("a hand batch is refused the same way", async () => {
  fresh();
  const res = await post({ kind: "batch", baseVersionId: "v1", reason: "batch", actions: [{ kind: "add", andrewId: AID, course: "90-707", to: "90-707 A" }] });
  assert.equal(res.status, 400, res.text);
  assert.equal(res.json.code, "second_alternative");
  assert.equal(res.json.error, SWITCH);
  assert.equal(head(), "v1");
});

test("an undo and a restore put back an earlier state and are not checked", async () => {
  fresh({ both: true });
  const drop = await post({
    kind: "drop",
    baseVersionId: "v1",
    reason: "one of them",
    assignments: rowsOf("v1").filter((r) => !(r[0] === AID && r[1] === "90-707")),
    unplaced: unplacedOf("v1"),
    summary: fx.SUMMARY,
    change: { student: AID, course: "90-707" },
  });
  assert.equal(drop.status, 201, drop.text);
  const undone = await post({ kind: "undo", baseVersionId: head() });
  assert.equal(undone.status, 201, undone.text);
  assert.equal(rowsOf(head()).filter((r) => r[0] === AID).length, 2, "back in both, as v1 was");
  const v = head();
  const restored = await post({ kind: "restore", baseVersionId: v, fromVersionId: "v1" });
  assert.equal(restored.status, 201, restored.text);
});

test("a re-import that newly places a student in a second course of one requirement is refused", async () => {
  fresh();
  const reimport = { filename: "schedule.xlsx", applied: 1, rejected: 0 };
  const rows = [...rowsOf("v1"), [AID, "90-707", "90-707 A", true]];
  const res = await fx.call(runsRoute, "POST", {
    email: fx.ERIN,
    params: { termId: "t1" },
    body: { datasetId: "ds1", settings: {}, programs: [], summary: fx.SUMMARY, unplaced: fx.unplaced(), kind: "reimport", baseRunId: "r1", source: { runId: "r1", versionId: "v1" }, assignments: rows, reimport },
  }, env);
  assert.equal(res.status, 400, res.text);
  assert.deepEqual(res.json, { error: SWITCH, code: "second_alternative", pushed: [`${AID}|90-707|90-711 A`] });
  assert.equal(env.db.read("terms/t1").headRunId, "r1");
});

test("Mark final asks about students already in two courses of one requirement, never blocks, and records the keys", async () => {
  fresh({ both: true });
  const markFinal = (extra = {}) => fx.call(runRoute, "PATCH", { email: fx.ERIN, params: r1, body: { status: "final", baseVersionId: head(), ...extra } }, env);
  const asked = await markFinal();
  assert.equal(asked.status, 400, asked.text);
  assert.deepEqual(asked.json, {
    error: `1 student is in two courses of one requirement: ${AID} (90-707 A and 90-711 A). A student should take one of them. You can fix this in Review, or mark final anyway.`,
    code: "second_alternative",
    pushed: [`${AID}|90-707+90-711`],
  });
  assert.equal(env.db.read("terms/t1/runs/r1").status, "draft");
  for (const wrong of [true, "x", [`${AID}|90-707`]]) {
    const no = await markFinal({ confirmSecondAlternative: wrong });
    assert.equal(no.status, 400, `${JSON.stringify(wrong)}: ${no.text}`);
  }
  const ok = await markFinal({ confirmSecondAlternative: asked.json.pushed });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(env.db.read("terms/t1/runs/r1").status, "final");
  const [details] = chainOf("schedule.finalized");
  assert.deepEqual([details.secondAlternativeConfirmed, details.secondAlternativeCount], [[`${AID}|90-707+90-711`], 1]);
});

test("Mark final with nobody in two courses asks nothing and records nothing", async () => {
  fresh();
  const ok = await fx.call(runRoute, "PATCH", { email: fx.ERIN, params: r1, body: { status: "final", baseVersionId: head() } }, env);
  assert.equal(ok.status, 200, ok.text);
  const [details] = chainOf("schedule.finalized");
  assert.equal(details.secondAlternativeConfirmed, undefined);
});
