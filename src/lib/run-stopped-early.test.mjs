// node --test src/lib/run-stopped-early.test.mjs — round 10 (L1): a build that reached the engine's time limit,
// through the REAL route handlers on the in-memory Firestore. Its `stoppedEarly` is kept on the run, in the chain
// details and in the activity row; a run stopped while placing (requests listed with the engine's STOPPED_REASON)
// can't be marked final, and one stopped while improving (complete, only less balanced) can. Synthetic ids only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { STOPPED_PREFIX } = await import("./final-check.ts");
const { SETTINGS_DEFAULTS } = await import("./types.ts");
const { chain } = await import("./chain-test.mjs");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = { runs: await route("terms/[termId]/runs"), run: await route("terms/[termId]/runs/[runId]") };
const t1 = { termId: "t1" };

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  // an exemptions file (for a course nobody takes), so a build on it is a real run, not practice: only a real run can
  // be marked final
  const ds = { ...fx.dataset(), exemptions: { x00000101: ["99-999"] } };
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gzipSync(Buffer.from(JSON.stringify(ds))) });
  for (const e of [fx.ERIN, fx.ED, fx.SUPER]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
const ok = (r, status = 200) => assert.equal(r.status, status, `${r.status} ${r.text.slice(0, 300)}`);

/** An engine build of the fixture term, as the page sends it: the head's placements, the engine's unplaced rows. */
const build = (stoppedEarly, unplaced) =>
  call(R.runs, "POST", {
    email: fx.ERIN,
    params: t1,
    body: {
      kind: "engine",
      datasetId: "ds1",
      settings: SETTINGS_DEFAULTS,
      programs: [],
      baseRunId: env.db.read("terms/t1").headRunId,
      source: null,
      assignments: fx.assignments(),
      unplaced,
      summary: { ...fx.SUMMARY, unplaced: unplaced.length },
      timingMs: 40_012.5,
      warnings: ["The build stopped at the time limit; this is the best schedule so far. Build again with fewer programs to finish."],
      ...(stoppedEarly === undefined ? {} : { stoppedEarly }),
    },
  });
const markFinal = (runId, versionId) =>
  call(R.run, "PATCH", { email: fx.ERIN, params: { termId: "t1", runId }, body: { status: "final", baseVersionId: versionId } });
// x00000003 and x00000004 still need 95-891: the time limit came before the engine reached them
const stoppedRows = () => [
  ["x00000003", "95-891", STOPPED_PREFIX],
  ["x00000004", "95-891", STOPPED_PREFIX],
];

test("a run stopped while placing is stored with its stage and can't be marked final", async () => {
  fresh();
  const made = await build("place", stoppedRows());
  ok(made, 201);
  const { run, version } = made.json;
  assert.equal(run.practice, false);
  assert.equal(run.stoppedEarly, "place");
  assert.equal(env.db.read(`terms/t1/runs/${run.id}`).stoppedEarly, "place", "kept on the run");
  const entry = chain(env).at(-1);
  assert.deepEqual([entry.type, entry.details.stoppedEarly], ["schedule.run_created", "place"], "and in the chain");
  const row = env.db.list("terms/t1/audit").find((e) => e.action === "run_created" && e.runId === run.id);
  assert.equal(row.meta.stoppedEarly, "place", "and in the activity row");
  const refused = await markFinal(run.id, version.id);
  assert.equal(refused.status, 409, refused.text);
  assert.equal(
    refused.json.error,
    "This version has 2 request(s) the build stopped before placing, at the time limit; build again with fewer programs, or place them, before marking it final.",
  );
  assert.equal(env.db.read(`terms/t1/runs/${run.id}`).status, "draft", "nothing was finalized");
  assert.equal(env.db.read("terms/t1").status, "open");
});

test("a run stopped while improving is complete: it can be marked final; a finished build stores null", async () => {
  fresh();
  const improve = await build("improve", fx.unplaced());
  ok(improve, 201);
  assert.equal(improve.json.run.stoppedEarly, "improve");
  ok(await markFinal(improve.json.run.id, improve.json.version.id));
  assert.equal(env.db.read(`terms/t1/runs/${improve.json.run.id}`).status, "final");

  fresh();
  const finished = await build(undefined, fx.unplaced());
  ok(finished, 201);
  assert.equal(finished.json.run.stoppedEarly, null);
  assert.equal(chain(env).at(-1).details.stoppedEarly, null);
});

test("stoppedEarly is one of the engine's three stages, or null", async () => {
  fresh();
  for (const bad of ["placing", 1, true, "PLACE"]) {
    const r = await build(bad, fx.unplaced());
    assert.equal(r.status, 400, `${JSON.stringify(bad)}: ${r.text}`);
    assert.match(r.json.error, /stoppedEarly/);
  }
  assert.equal(env.db.read("terms/t1").headRunId, "r1", "a refused run is not written");
  for (const stage of ["second_pass", null]) ok(await build(stage, fx.unplaced()), 201);
});
