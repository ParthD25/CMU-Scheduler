// node --test src/lib/createrun-tba.test.mjs — 2026-11-20 (the owner, 2026-11-19 late: the TBA question). ONE case
// through both languages, so the engine (scheduler/engine.py, Settings.place_tba) and the server's build gate
// (store.ts createRun, section-kind.ts rowsBuildMayNotAdd) can only change together:
//   the fixture term with 93-801 A given no set time, and the Master sheet putting x00000101 in it.
//   With the answer "no", Python's `schedule` op keeps x00000101 there (a kept row), places nobody new in it and lists
//   x00000102 under needs attention with the plain reason; the server saves exactly that answer. The same answer with
//   x00000102 planted in 93-801 A is refused with the plain message, and saved when the run said yes.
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
const { tbaLeftOut } = await import("./section-kind.ts");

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

const SEED = [["x00000101", "93-801", "93-801 A"]];
function dataset() {
  const ds = fx.dataset();
  ds.sections.find((s) => s.course === "93-801").meetings = []; // no set time this term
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
const build = (placeTba) =>
  camelKeys(py({ op: "schedule", dataset: snakeKeys(dataset()), settings: { place_tba: placeTba }, locks: "keep", assignments: SEED.map((r) => [...r, true]), unplaced: [] }));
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

test("answer no: the engine keeps the Master row in the TBA class and leaves the rest out; the server saves exactly that", async () => {
  const result = build(false);
  assert.equal(result.settings.placeTba, false, "the run records the answer");
  assert.deepEqual(result.assignments.filter((r) => r[2] === "93-801 A"), [["x00000101", "93-801", "93-801 A", true]]);
  assert.deepEqual(result.unplaced, [["x00000102", "93-801", tbaLeftOut("93-801")]]);
  assert.ok(result.warnings.includes("This build does not place students in classes with no set time (TBA). Left out: 93-801 (1 student). Needs attention lists them, one line per class."), result.warnings.join("\n"));
  assert.ok(!result.warnings.some((w) => w.includes("independent check")));
  fresh();
  const r = await save(result);
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.run.settings.placeTba, false);
});

test("a new row in the TBA class is refused with the plain message; the same row saves when the run said yes", async () => {
  const result = build(false);
  const planted = [...result.assignments, ["x00000102", "93-801", "93-801 A", false]];
  fresh();
  const r = await save(result, planted);
  assert.equal(r.status, 400, r.text);
  assert.equal(
    r.json.error,
    "This build placed a student in a class it does not use: 93-801 A (no set time, and this build does not place students in classes with no time). The scheduler never does that, so the page sent something the build did not make. Build again.",
  );
  // sent as locked, a row is still not a kept row (the Master seed names only x00000101)
  fresh();
  const locked = await save(result, [...result.assignments, ["x00000102", "93-801", "93-801 A", true]]);
  assert.equal(locked.status, 400, locked.text);
  // yes: the TBA class is an ordinary class, both rows save
  const yes = build(true);
  assert.equal(yes.assignments.filter((x) => x[2] === "93-801 A").length, 2);
  fresh();
  assert.equal((await save(yes)).status, 201);
  // no answer on the wire (placeTba stripped) is read as no, so the build may not fill the TBA class and the second
  // row is refused (2026-11-20 external review: missing = exclude)
  fresh();
  const unanswered = Object.fromEntries(Object.entries(yes.settings).filter(([k]) => k !== "placeTba"));
  assert.equal((await save({ ...yes, settings: unanswered })).status, 400);
});

test("review: a build sent with another TBA answer than the term saved is refused; the saved answer builds", async () => {
  const { TBA_ANSWER_CHANGED } = await import("./store.ts");
  const answered = (placeTba) => env.seed("terms/t1", { ...env.db.read("terms/t1"), settingsDefaults: { ...(env.db.read("terms/t1").settingsDefaults ?? {}), placeTba } });
  const yes = build(true);
  const no = build(false);
  const strip = (r) => ({ ...r, settings: Object.fromEntries(Object.entries(r.settings).filter(([k]) => k !== "placeTba")) });
  // the term said no: a page that sends yes is refused (its effective answer is include, which differs)
  fresh();
  answered(false);
  let r = await save(yes);
  assert.equal(r.status, 409, r.text);
  assert.equal(r.json.error, TBA_ANSWER_CHANGED);
  // no answer on the wire (read as no) now AGREES with a saved no, so the no-run saves (2026-11-20 external review)
  fresh();
  answered(false);
  assert.equal((await save(strip(no))).status, 201, "no answer on the wire agrees with a saved no");
  fresh();
  answered(false);
  assert.equal((await save(no)).status, 201);
  // the term said yes: a run sent with no, or with no answer (read as no), disagrees and is refused; yes saves
  fresh();
  answered(true);
  assert.equal((await save(no)).status, 409);
  fresh();
  answered(true);
  assert.equal((await save(strip(no))).status, 409, "no answer on the wire disagrees with a saved yes");
  fresh();
  answered(true);
  assert.equal((await save(yes)).status, 201);
});
