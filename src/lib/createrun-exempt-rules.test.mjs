// node --test src/lib/createrun-exempt-rules.test.mjs. 2026-11-20 (review): the saved exempt answers per (program,
// either-or cell) are the term's own, like the TBA answer and the preferences setting, so the server refuses a build
// whose dataset carries other answers than the term has saved at the commit (store.ts createRun, EXEMPT_RULES_CHANGED),
// read from the term snapshot the transaction already took: every read still comes before the first write (the
// in-memory Firestore refuses a read after a write). The same harness as createrun-preferences.test.mjs: the real
// `schedule` op (webapi.dispatch) and the real route on the in-memory Firestore (test-firestore.mjs). Synthetic ids only.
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
const { EXEMPT_RULES_CHANGED } = await import("./store.ts");
const { personalApprovedExemptionsRef, personalExemptionAnswersRef } = await import("./personal-exemptions.ts");

const API = new URL("../app/api/", import.meta.url);
const runsRoute = await import(new URL("terms/[termId]/runs/route.ts", API).href);
const termRoute = await import(new URL("terms/[termId]/route.ts", API).href);
const datasetsRoute = await import(new URL("terms/[termId]/datasets/route.ts", API).href);
const { datasetForBuild } = await import("./build-choices.ts");
const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));
const python = existsSync(".venv/bin/python") ? ".venv/bin/python" : existsSync(".venv/Scripts/python.exe") ? ".venv/Scripts/python.exe" : "python";
const OP = "import json, sys\nfrom scheduler.webapi import dispatch\nprint(json.dumps(dispatch(json.load(sys.stdin))))";
const py = (input) => {
  const out = spawnSync(python, ["-c", OP], { input: JSON.stringify(input), encoding: "utf8", env: { ...process.env, PYTHONUTF8: "1" }, maxBuffer: 1 << 26 });
  assert.equal(out.status, 0, out.stderr);
  return JSON.parse(out.stdout);
};

const K = "MISM|95-703;95-891"; // a well-formed per-cell key: the check compares answers, not the map
function dataset(rules) {
  const ds = fx.dataset();
  ds.exemptions = { x00000004: ["95-891"] }; // an exemptions file was read: not a practice run
  if (rules) ds.exemptRules = rules;
  return ds;
}
let env;
function fresh(datasetRules, termRules) {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed("terms/t1", { ...env.db.read("terms/t1"), headRunId: null });
  if (termRules) env.seed(personalExemptionAnswersRef("t1", `uid-${fx.ERIN}`).path, { exemptRules: termRules });
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(dataset(datasetRules)) });
  for (const e of [fx.ERIN, fx.ED, fx.SUPER]) forgetNoAccess(e);
}
const build = (input = dataset()) => camelKeys(py({ op: "schedule", dataset: snakeKeys(input), settings: { place_tba: true }, locks: "keep", assignments: [], unplaced: [] }));
const save = (result, datasetId = "ds1", email = fx.ERIN) =>
  fx.call(runsRoute, "POST", {
    email,
    params: { termId: "t1" },
    body: {
      kind: "engine", datasetId, settings: result.settings, programs: [], baseRunId: null, source: null,
      assignments: result.assignments, unplaced: result.unplaced, summary: result.summary, timingMs: result.timingMs, warnings: result.warnings,
    },
  }, env);

test("a build whose dataset carries other exempt answers than the term saved is refused; matching answers save", async () => {
  const r = build();
  // the same answers (none, or the same map): saved
  for (const [onDataset, onTerm] of [[undefined, undefined], [{ [K]: "first_only" }, { [K]: "first_only" }]]) {
    fresh(onDataset, onTerm);
    const ok = await save(r);
    assert.equal(ok.status, 201, ok.text);
  }
  // an answer changed, added or taken away while the build ran: refused, nothing saved
  for (const [onDataset, onTerm] of [
    [{ [K]: "first_only" }, { [K]: "whole" }],
    [undefined, { [K]: "whole" }],
    [{ [K]: "whole" }, undefined],
  ]) {
    fresh(onDataset, onTerm);
    const no = await save(r);
    assert.equal(no.status, 409, no.text);
    assert.equal(no.json.error, EXEMPT_RULES_CHANGED);
    assert.equal(env.db.read("terms/t1").headRunId, null);
  }
});

test("an engine run requires the owner approval revision used to build it", async () => {
  fresh();
  const cellKey = "BIDA|95-703;95-891";
  const oldId = "a".repeat(64);
  const activeId = "b".repeat(64);
  const source = { ...dataset(), placementGroups: [{ id: "bida-pair", program: "BIDA", courses: ["95-703", "95-891"] }] };
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(source) });
  const activate = (proposalId) => env.seed(personalApprovedExemptionsRef("ws1", `uid-${fx.ERIN}`).path, { approvedExemptionRules: { [cellKey]: { rule: "first_only", proposalId } } });
  const prepare = async () => {
    const read = await fx.call(termRoute, "GET", { email: fx.ERIN, params: { termId: "t1" } }, env);
    assert.equal(read.status, 200, read.text);
    assert.equal(read.json.term.exemptRules, undefined);
    const ds = datasetForBuild(source, { roomCaps: [] }, undefined, { items: [], decisions: [] }, undefined, undefined, read.json.term.approvedExemptionRules);
    const uploaded = await fx.call(datasetsRoute, "POST", { email: fx.ERIN, params: { termId: "t1" }, body: {
      dataset: ds, importReport: { errors: [], warnings: [] }, inputs: {}, derived: true, baseDatasetId: "ds1",
    } }, env);
    assert.equal(uploaded.status, 201, uploaded.text);
    return { ds, id: uploaded.json.datasetId };
  };
  activate(oldId);
  const colleague = await fx.call(termRoute, "GET", { email: fx.ED, params: { termId: "t1" } }, env);
  assert.equal(colleague.status, 200, colleague.text);
  assert.equal(colleague.json.term.approvedExemptionRules, undefined);
  const old = await prepare();
  assert.deepEqual(old.ds.exemptionApprovalIds, { [cellKey]: oldId });
  const result = build(old.ds);
  activate(activeId);
  const stale = await save(result, old.id);
  assert.equal(stale.status, 409, stale.text);
  assert.equal(stale.json.error, EXEMPT_RULES_CHANGED);
  assert.equal(env.db.read("terms/t1").headRunId, null);
  const current = await prepare();
  assert.notEqual(current.id, old.id, "the approval revision is part of the immutable inputs");
  const anotherEditor = await save(result, current.id, fx.ED);
  assert.equal(anotherEditor.status, 409, anotherEditor.text);
  assert.equal(anotherEditor.json.error, EXEMPT_RULES_CHANGED);
  assert.equal((await save(result, current.id)).status, 201);
});

test("an engine save waits for the initiating editor to resolve conflicting reordered answers", async () => {
  const key = "BIDA|95-703;95-891";
  const old = "BIDA|95-891;95-703";
  const saved = { [key]: "first_only", [old]: "whole" };
  fresh(undefined, saved);
  const source = { ...dataset(), placementGroups: [{ id: "bida-pair", programs: ["BIDA"], courses: ["95-703", "95-891"] }] };
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(source) });
  const before = await save(build(source));
  assert.equal(before.status, 409, before.text);
  assert.match(before.json.error, /conflicting saved exemption answers/);

  const patched = await fx.call(termRoute, "PATCH", { email: fx.ERIN, params: { termId: "t1" },
    body: { exemptRules: { [key]: "whole" } } }, env);
  assert.equal(patched.status, 200, patched.text);
  assert.deepEqual(patched.json.term.exemptRules, { [key]: "whole" });
  const ds = datasetForBuild(source, { roomCaps: [] }, undefined, { items: [], decisions: [] }, undefined, patched.json.term.exemptRules);
  const uploaded = await fx.call(datasetsRoute, "POST", { email: fx.ERIN, params: { termId: "t1" }, body: {
    dataset: ds, importReport: { errors: [], warnings: [] }, inputs: {}, derived: true, baseDatasetId: "ds1",
  } }, env);
  assert.equal(uploaded.status, 201, uploaded.text);
  const result = build(ds);
  assert.ok(result.assignments.some(([id, course]) => id === "x00000001" && course === "95-703"));
  assert.ok(!result.assignments.some(([id, course]) => id === "x00000004" && (course === "95-703" || course === "95-891")));
  const accepted = await save(result, uploaded.json.datasetId);
  assert.equal(accepted.status, 201, accepted.text);
});
