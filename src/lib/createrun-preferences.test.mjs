// node --test src/lib/createrun-preferences.test.mjs. 2026-11-20 (the build plan 4): the term's "Use students'
// preferred courses when nothing else decides" is the term's own, so the server refuses a build sent with another
// value than the term has saved at the commit (store.ts createRun, PREFERENCES_CHANGED), read from the term snapshot the
// transaction already took: every read still comes before the first write (the in-memory Firestore refuses a read
// after a write). The same harness as createrun-tba.test.mjs. Below, its description of the TBA case, kept as is:
// node --test src/lib/createrun-tba.test.mjs (the owner, 2026-11-19 late: the TBA question). ONE case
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


const withPrefs = (on) => {
  const r = build(true);
  return { ...r, settings: { ...r.settings, usePreferences: on } };
};
const termSays = (on) =>
  env.seed("terms/t1", { ...env.db.read("terms/t1"), settingsDefaults: { ...(env.db.read("terms/t1").settingsDefaults ?? {}), ...(on === undefined ? {} : { usePreferences: on }) } });

test("the engine echoes the setting in the run's settings (off by default)", () => {
  const r = build(true);
  assert.equal(r.settings.usePreferences, false);
  const on = camelKeys(py({ op: "schedule", dataset: snakeKeys(dataset()), settings: { place_tba: true, use_preferences: true }, locks: "keep", assignments: SEED.map((x) => [...x, true]), unplaced: [] }));
  assert.equal(on.settings.usePreferences, true);
});

test("a build sent with another preferences setting than the term saved is refused; the matching one saves", async () => {
  const { PREFERENCES_CHANGED } = await import("./preferences.ts");
  // the term has it on: a run sent off, or with no value (an older page), is refused
  for (const sent of [withPrefs(false), (() => { const r = build(true); const s = { ...r.settings }; delete s.usePreferences; return { ...r, settings: s }; })()]) {
    fresh();
    termSays(true);
    const r = await save(sent);
    assert.equal(r.status, 409, r.text);
    assert.equal(r.json.error, PREFERENCES_CHANGED);
  }
  fresh();
  termSays(true);
  const ok = await save(withPrefs(true));
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.json.run.settings.usePreferences, true);
  // the term has it off, or never set it: a run sent on is refused, off (or no value) saves
  for (const term of [false, undefined]) {
    fresh();
    termSays(term);
    assert.equal((await save(withPrefs(true))).status, 409);
    fresh();
    termSays(term);
    assert.equal((await save(withPrefs(false))).status, 201);
  }
});
