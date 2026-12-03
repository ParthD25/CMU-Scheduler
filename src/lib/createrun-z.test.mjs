// node --test src/lib/createrun-z.test.mjs — 2026-11-20 (the build plan's section 7: Z sections). ONE case through both
// languages, so the engine (scheduler/engine.py, models.build_may_fill) and the server's build gate (store.ts createRun,
// section-kind.ts rowsBuildMayNotAdd) can only change together: the fixture term with 93-801's only section lettered Z1,
// and the Master sheet putting x00000101 in it. Python's `schedule` op keeps x00000101 there (a kept row), places nobody
// new in it, lists x00000102 under needs attention with the plain reason and names the kept row in one note; the server
// saves exactly that answer. The same answer with x00000102 planted in Z1 is refused, whatever the TBA answer.
// The real op (webapi.dispatch) and the real route on the in-memory Firestore (test-firestore.mjs). Synthetic ids only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { camelKeys, snakeKeys } = await import("./wire-keys.ts");
const { zOnlyReason } = await import("./section-kind.ts");

const API = new URL("../app/api/", import.meta.url);
const runsRoute = await import(new URL("terms/[termId]/runs/route.ts", API).href);
const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));
const python = existsSync(".venv/bin/python") ? ".venv/bin/python" : existsSync(".venv/Scripts/python.exe") ? ".venv/Scripts/python.exe" : "python";
const OP = "import json, sys\nfrom scheduler.webapi import dispatch\nprint(json.dumps(dispatch(json.load(sys.stdin))))";
const py = (input) => {
  const out = spawnSync(python, ["-c", OP], { input: JSON.stringify(input), encoding: "utf8", env: { ...process.env, PYTHONUTF8: "1" }, maxBuffer: 1 << 26 });
  assert.equal(out.status, 0, out.stderr);
  return JSON.parse(out.stdout);
};

const SEED = [["x00000101", "93-801", "93-801 Z1"]];
function dataset() {
  const ds = fx.dataset();
  ds.sections.find((s) => s.course === "93-801").section = "Z1"; // the course's only section is a Z section
  ds.exemptions = { x00000004: ["95-891"] }; // an exemptions file was read: not a practice run
  return ds;
}
let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed("terms/t1", { ...env.db.read("terms/t1"), headRunId: null });
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(dataset()), seed: gz(SEED) });
  for (const e of [fx.ERIN, fx.ED, fx.SUPER]) forgetNoAccess(e);
}
const build = (settings = {}) =>
  camelKeys(py({ op: "schedule", dataset: snakeKeys(dataset()), settings, locks: "keep", assignments: SEED.map((r) => [...r, true]), unplaced: [] }));
const save = (result, assignments = result.assignments) =>
  fx.call(runsRoute, "POST", {
    email: fx.ERIN,
    params: { termId: "t1" },
    body: {
      kind: "engine", datasetId: "ds1", settings: result.settings, programs: [], baseRunId: null, source: null,
      assignments, unplaced: result.unplaced, summary: result.summary, timingMs: result.timingMs, warnings: result.warnings,
      seededFromMaster: { kept: assignments.filter((r) => r[3]).length, unknown: 0, notInDataset: 0 },
    },
  }, env);

test("the engine keeps the Master row in the Z section, places nobody new there and names the kept row; the server saves it", async () => {
  const result = build();
  assert.deepEqual(result.assignments.filter((r) => r[2] === "93-801 Z1"), [["x00000101", "93-801", "93-801 Z1", true]]);
  assert.deepEqual(result.unplaced, [["x00000102", "93-801", zOnlyReason("93-801", ["Z1"])]]);
  assert.ok(result.warnings.includes("1 student is in a Z section, kept as placed: x00000101 (93-801 Z1). The scheduler does not place students in Z sections."), result.warnings.join("\n"));
  assert.ok(!result.warnings.some((w) => w.includes("independent check")));
  assert.equal(result.summary.spreadMeasure, 3);
  fresh();
  const r = await save(result);
  assert.equal(r.status, 201, r.text);
});

test("a new row in a Z section is refused with the plain message, whatever the TBA answer", async () => {
  for (const settings of [{}, { place_tba: true }, { place_tba: false }]) {
    const result = build(settings);
    fresh();
    const r = await save(result, [...result.assignments, ["x00000102", "93-801", "93-801 Z1", false]]);
    assert.equal(r.status, 400, r.text);
    assert.equal(
      r.json.error,
      "This build placed a student in a class it does not use: 93-801 Z1 (a Z section). The scheduler never does that, so the page sent something the build did not make. Build again.",
    );
    // sent as locked, a row is still not a kept row (the Master seed names only x00000101)
    fresh();
    assert.equal((await save(result, [...result.assignments, ["x00000102", "93-801", "93-801 Z1", true]])).status, 400);
  }
});
