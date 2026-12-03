// node --test src/lib/choices-default-server.test.mjs. Review (2026-11-21), the owner's model rule 1: an either-or cell
// with no office pick takes its first course, with no "which default" question, so a term whose stored choices hold
// one with no pick (what a Convert of the school workbooks leaves) still saves an engine build and still marks it final.
// The item is synced through the real choices route (Upload's Convert path), the build and Mark final go through the
// real runs routes on the in-memory Firestore. Synthetic ids only.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  choices: await route("terms/[termId]/choices"),
  runs: await route("terms/[termId]/runs"),
  run: await route("terms/[termId]/runs/[runId]"),
};
const t1 = { termId: "t1" };
let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  for (const e of [fx.ERIN, fx.ED]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
const headOf = () => env.db.read(`terms/t1/runs/${env.db.read("terms/t1").headRunId}`).headVersionId;

async function syncUndecided() {
  const s = await call(R.choices, "POST", { email: fx.ERIN, params: t1, body: { action: "sync", items: [{ id: "BIDA|95-703+95-704", program: "BIDA", courses: ["95-703", "95-704"] }] } });
  assert.equal(s.status, 200, s.text);
  const g = await call(R.choices, "GET", { email: fx.ERIN, params: t1 });
  assert.deepEqual([g.json.items.length, g.json.decisions.length], [1, 0], "one stored choice, no pick");
}

test("an engine build saves while a stored either-or choice has no pick", async () => {
  fresh();
  await syncUndecided();
  const body = { kind: "engine", datasetId: "ds1", settings: {}, programs: [], baseRunId: "r1", assignments: fx.assignments(), unplaced: fx.unplaced(), summary: fx.SUMMARY };
  const r = await call(R.runs, "POST", { email: fx.ERIN, params: t1, body });
  assert.equal(r.status, 201, r.text);
});

test("Mark final passes while a stored either-or choice has no pick", async () => {
  fresh();
  await syncUndecided();
  const r = await call(R.run, "PATCH", { email: fx.ERIN, params: { termId: "t1", runId: "r1" }, body: { status: "final", baseVersionId: headOf() } });
  assert.equal(r.status, 200, r.text);
  assert.equal(env.db.read("terms/t1").status, "final");
});
