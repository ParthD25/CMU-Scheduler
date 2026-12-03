import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const { getDataset, getVersion } = await import("./store.ts");
const { uploadRecordId } = await import("./dataset-source.ts");
const api = await import("../app/api/terms/[termId]/withdrawals/route.ts");
const fx = await import("./advisor-fixture.mjs");
const input = { runId: "r1", versionId: "v1", latestDatasetId: "ds1", withdrawals: ["x00000003"] };
const post = (env, body = input) => fx.call(api, "POST", { email: fx.ED, params: { termId: "t1" }, body }, env);

test("saving withdrawals creates a draft and roster without changing previous runs or the upload record", async (t) => {
  const env = installTestFirestore();
  fx.seedWorld(env);
  const base = env.db.read("terms/t1/runs/r1");
  const upload = env.db.read("terms/t1/datasets/ds1");
  env.seed("terms/t1/datasets/ds1", { ...upload, seed: gzipSync(JSON.stringify([
    ["x00000003", "95-703", "95-703 B"], ["x00000001", "95-703", "95-703 A"],
  ])) });
  const engine = fx.stubEngine((body) => {
    assert.equal(body.op, "report");
    assert.ok(body.dataset.students.every((s) => s.andrew_id !== "x00000003"));
    assert.ok(body.assignments.every(([id]) => id !== "x00000003"));
    return Response.json({ summary: base.summary });
  });
  t.after(engine.restore);
  const saved = await post(env);
  assert.equal(saved.status, 201, saved.text);
  const { run, version, dataset, assignments, unplaced } = saved.json;
  assert.equal(run.status, "draft");
  assert.equal(run.kind, "withdrawals");
  assert.deepEqual(run.source, { runId: "r1", versionId: "v1" });
  assert.equal(dataset.students.length, fx.dataset().students.length - 1);
  assert.equal(assignments.length, fx.assignments().length - 1);
  assert.ok(unplaced.every(([id]) => id !== "x00000003"));
  const current = env.db.read("terms/t1");
  assert.equal(current.headRunId, run.id);
  assert.equal(current.latestDatasetId, run.datasetId);
  const next = await getDataset("t1", current.latestDatasetId);
  assert.deepEqual(next.masterSeed, [["x00000001", "95-703", "95-703 A"]]);
  assert.equal(uploadRecordId(next), "ds1");
  assert.equal((await getVersion("t1", run.id, version.id)).assignments.length, assignments.length);
  assert.deepEqual((await getVersion("t1", "r1", "v1")).assignments, fx.assignments());
  assert.equal((await getDataset("t1", "ds1")).dataset.students.length, fx.dataset().students.length);
  const repeated = await post(env);
  assert.equal(repeated.status, 409, repeated.text);
  assert.equal(env.db.read("terms/t1").headRunId, run.id);
});

test("the current draft does not accept a modified set of section moves", async (t) => {
  const env = installTestFirestore();
  fx.seedWorld(env);
  const engine = fx.stubEngine((body) => {
    assert.equal(body.op, "check");
    return Response.json({ stopped_early: false, moves: [] });
  });
  t.after(engine.restore);
  const rejected = await post(env, { ...input, moves: [
    { andrewId: "x00000001", course: "95-703", from: "95-703 A", to: "95-703 B" },
  ] });
  assert.equal(rejected.status, 409, rejected.text);
  assert.equal(env.db.read("terms/t1").headRunId, "r1");
  assert.equal(env.db.read("terms/t1").latestDatasetId, "ds1");
});

test("a run with saved build policies keeps a separate, filtered source roster for the next build", async (t) => {
  const env = installTestFirestore();
  fx.seedWorld(env);
  const run = env.db.read("terms/t1/runs/r1");
  env.seed("terms/t1/runs/r1", { ...run, datasetId: "dsrun" });
  env.seed("terms/t1/datasets/dsrun", {
    ...env.db.read("terms/t1/datasets/ds1"), derived: true, baseDatasetId: "ds1",
    blob: gzipSync(JSON.stringify({ ...fx.dataset(), exemptRules: { "BIDA|95-703;95-891": "whole" } })),
  });
  const engine = fx.stubEngine(() => Response.json({ summary: run.summary }));
  t.after(engine.restore);
  const applied = await post(env);
  assert.equal(applied.status, 201, applied.text);
  const target = applied.json.run.datasetId;
  const latest = env.db.read("terms/t1").latestDatasetId;
  assert.notEqual(target, latest);
  const revised = await getDataset("t1", target);
  const source = await getDataset("t1", latest);
  assert.deepEqual(revised.dataset.exemptRules, { "BIDA|95-703;95-891": "whole" });
  assert.equal(source.dataset.exemptRules, undefined);
  assert.equal(revised.baseDatasetId, latest);
  assert.equal(uploadRecordId(revised), "ds1");
  assert.equal(uploadRecordId(source), "ds1");
  assert.ok(source.dataset.students.every((student) => student.andrewId !== "x00000003"));
});
