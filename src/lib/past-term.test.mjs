// node --test src/lib/past-term.test.mjs — a past year stored for its records (the plan's A4 and listTermRefs), through
// the REAL route handlers on the in-memory Firestore: a term's `past` flag; the baseline run's rules (its clashes are
// kept and counted, it is never "practice", and it is marked final without the engine run's gate, while the STALE,
// head and test checks still hold); the filed-original ids a dataset's inputs may carry; and listTermRefs, the term
// names Ask resolves, memoized for a minute and cleared when a term is created or its status changes.
// Synthetic ids only (advisor-fixture.mjs); no student name or address is written here.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { listTermRefs } = await import("./store.ts");
const { SETTINGS_DEFAULTS } = await import("./types.ts");
const { chain } = await import("./chain-test.mjs");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  terms: await route("terms"),
  term: await route("terms/[termId]"),
  runs: await route("terms/[termId]/runs"),
  run: await route("terms/[termId]/runs/[runId]"),
  datasets: await route("terms/[termId]/datasets"),
};
const t1 = { termId: "t1" };

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  for (const e of [fx.ERIN, fx.ED, fx.SUPER, "stranger@school.edu"]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
  return env;
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
const ok = (r, status = 200) => assert.equal(r.status, status, `${r.status} ${r.text.slice(0, 300)}`);
const term = () => env.db.read("terms/t1");

/** The rows a past year's Master sheet could hold: two students in 95-703 C and 95-891 A (both TR 9:00: two clashes),
 *  x00000003 without 95-891 and x00000004 without anything (required courses neither placed nor listed as unplaced). */
const storedRows = () => [
  ["x00000001", "95-703", "95-703 C", true],
  ["x00000001", "95-891", "95-891 A", true],
  ["x00000002", "95-703", "95-703 C", true],
  ["x00000002", "95-891", "95-891 A", true],
  ["x00000003", "95-703", "95-703 B", true],
  ["x00000101", "95-703", "95-703 A", true],
  ["x00000101", "93-801", "93-801 A", true],
  ["x00000102", "95-703", "95-703 B", true],
  ["x00000102", "93-801", "93-801 A", true],
];
const runBody = (kind, extra = {}) => ({
  kind,
  datasetId: "ds1",
  settings: SETTINGS_DEFAULTS,
  programs: [],
  label: kind === "baseline" ? "Stored from the Master sheet" : "",
  baseRunId: term().headRunId,
  source: null,
  assignments: storedRows(),
  unplaced: [],
  summary: { ...fx.SUMMARY, assignments: 9, unplaced: 0 },
  reimport: { filename: "Master sheet-schedule.csv", applied: 9, rejected: 0 },
  ...extra,
});
const newRun = (kind, extra = {}) => call(R.runs, "POST", { email: fx.ERIN, params: t1, body: runBody(kind, extra) });
const markFinal = (runId, baseVersionId) => call(R.run, "PATCH", { email: fx.ERIN, params: { termId: "t1", runId }, body: { status: "final", baseVersionId } });

// ---------- the term's `past` flag ----------
test("POST /api/terms: `past` is stored, in the audit meta and the chain details; a non-boolean is a 400; default false", async () => {
  fresh();
  const body = { season: "Fall", year: 2025, name: "Fall 2025", dataMode: "real" };
  const made = await call(R.terms, "POST", { email: fx.ERIN, body: { ...body, past: true } });
  ok(made, 201);
  assert.equal(made.json.term.past, true);
  assert.equal(made.json.term.status, "open");
  const id = made.json.term.id;
  assert.equal(env.db.read(`terms/${id}`).past, true);
  const created = env.db.list(`terms/${id}/audit`).find((e) => e.action === "term_created");
  assert.equal(created.meta.past, true);
  const entry = chain(env).at(-1);
  assert.equal(entry.type, "term.created");
  assert.equal(entry.details.past, true);
  // a current term: false, stored as such
  const plain = await call(R.terms, "POST", { email: fx.ERIN, body: { ...body, name: "Fall 2024", year: 2024 } });
  ok(plain, 201);
  assert.equal(plain.json.term.past, false);
  assert.equal(env.db.read(`terms/${plain.json.term.id}`).past, false);
  // anything but true / false
  for (const past of ["yes", 1, null, "true"]) {
    const bad = await call(R.terms, "POST", { email: fx.ERIN, body: { ...body, name: "Fall 2023", year: 2023, past } });
    assert.equal(bad.status, 400, `past ${JSON.stringify(past)}: ${bad.text}`);
    assert.equal(bad.json.error, "past must be true or false.");
  }
  assert.equal(env.db.list("terms").filter((t) => t.name === "Fall 2023").length, 0, "a refused term is not written");
});

// ---------- the baseline run: a record of what happened ----------
test("POST …/runs: a baseline run keeps its two clashes and counts them; the same rows as an engine run are a 400", async () => {
  fresh();
  const engine = await newRun("engine");
  assert.equal(engine.status, 400, engine.text);
  // 2026-11-05 (the Builder's decision 1): the refusal names the first pair, the rule and the real alternates, no Save anyway
  assert.match(engine.json.error, /^The schedule has 2 time conflicts: x\d{8}: .+ and .+ meet at the same time Monday to Thursday \(and 1 more\)\. A Monday-to-Thursday overlap is never saved; a Friday overlap is allowed and needs nothing\. /);
  assert.doesNotMatch(engine.json.error, /Save anyway/);
  assert.equal(term().headRunId, "r1", "nothing was written");
  const base = await newRun("baseline");
  ok(base, 201);
  assert.equal(base.json.run.kind, "baseline");
  assert.equal(base.json.run.summary.hardConflicts, 2, "the server counts the clashes it kept");
  assert.equal(base.json.version.summary.hardConflicts, 2);
  assert.equal(base.json.run.summary.assignments, 9);
  assert.equal(base.json.version.kind, "reimport");
  assert.equal(base.json.run.label, "Stored from the Master sheet");
  assert.equal(term().headRunId, base.json.run.id);
  const stored = env.db.read(`terms/t1/runs/${base.json.run.id}`);
  assert.equal(stored.summary.hardConflicts, 2);
  assert.equal(stored.practice, false);
  const entry = chain(env).at(-1);
  assert.deepEqual([entry.type, entry.details.kind, entry.details.practice, entry.details.summary.hardConflicts], ["schedule.run_created", "baseline", false, 2]);
});

test("practice: a baseline run on a dataset without exemptions is not practice; an engine run on the same dataset is", async () => {
  fresh();
  assert.deepEqual(env.db.read("terms/t1/datasets/ds1").inputs, {}, "the fixture's dataset has no exemptions file");
  const engine = await newRun("engine", { assignments: fx.assignments(), unplaced: fx.unplaced(), summary: fx.SUMMARY });
  ok(engine, 201);
  assert.equal(engine.json.run.practice, true);
  const base = await newRun("baseline");
  ok(base, 201);
  assert.equal(base.json.run.practice, false);
  assert.equal(env.db.read(`terms/t1/runs/${base.json.run.id}`).practice, false);
});

test("PATCH …/runs/{r} final: a baseline run with a clash and a missing required course becomes final; an engine run with a missing course is a 409", async () => {
  fresh();
  // the engine run: no clash (createRun would refuse it), but x00000003 and x00000004 lack 95-891 with no unplaced row
  const engine = await newRun("engine", { assignments: fx.assignments(), unplaced: [], summary: { ...fx.SUMMARY, unplaced: 0 } });
  ok(engine, 201);
  const refused = await markFinal(engine.json.run.id, engine.json.version.id);
  assert.equal(refused.status, 409, refused.text);
  assert.match(refused.json.error, /required course\(s\) are neither placed nor listed as unplaced/);
  assert.equal(term().status, "open");
  // the stored year: two clashes, missing courses, final all the same
  const base = await newRun("baseline");
  ok(base, 201);
  const stale = await markFinal(base.json.run.id, engine.json.version.id);
  assert.equal(stale.status, 409, "a version that is not the run's head is still refused");
  assert.equal(stale.json.error, "Someone changed this run; reload.");
  const final = await markFinal(base.json.run.id, base.json.version.id);
  ok(final);
  assert.equal(final.json.run.status, "final");
  assert.equal(final.json.run.finalizedBy, fx.ERIN);
  assert.equal(term().status, "final");
  assert.equal(term().finalRunId, base.json.run.id);
  assert.equal(env.db.read(`terms/t1/runs/${base.json.run.id}`).status, "final");
  assert.equal(env.db.read(`terms/t1/runs/${engine.json.run.id}`).status, "draft", "the other run is untouched");
  assert.equal(chain(env).at(-1).type, "schedule.finalized");
  // Undo final still works for a stored year
  const undone = await call(R.run, "PATCH", { email: fx.ERIN, params: { termId: "t1", runId: base.json.run.id }, body: { status: "draft" } });
  ok(undone);
  assert.equal(term().status, "open");
});

test("PATCH …/runs/{r} final: a baseline test run, and a baseline run a newer one replaced, stay refused (those checks are not relaxed)", async () => {
  fresh();
  const testRun = await newRun("baseline", { status: "test" });
  ok(testRun, 201);
  const refused = await markFinal(testRun.json.run.id, testRun.json.version.id);
  assert.equal(refused.status, 409, refused.text);
  assert.equal(refused.json.error, "A test run can't be marked final.");
  const older = await newRun("baseline", { baseRunId: testRun.json.run.id });
  ok(older, 201);
  const newer = await newRun("baseline", { baseRunId: older.json.run.id });
  ok(newer, 201);
  const replaced = await markFinal(older.json.run.id, older.json.version.id);
  assert.equal(replaced.status, 409, replaced.text);
  assert.match(replaced.json.error, /replaced by a newer one/);
  assert.equal(term().status, "open");
  assert.equal(env.db.read(`terms/t1/runs/${older.json.run.id}`).status, "draft");
});

// ---------- the filed originals an input came from ----------
const inputMeta = (extra = {}) => ({
  filename: "Master sheet.xlsx",
  sha256: "ab".repeat(32),
  rows: 6,
  columns: ["andrew_id", "program"],
  mapping: { andrew_id: "Andrew ID" },
  mappingName: null,
  droppedColumns: ["Last", "First"],
  ...extra,
});
const postDataset = (inputs, exempt = ["95-891"]) => {
  const dataset = { ...fx.dataset(), exemptions: { x00000004: exempt } }; // not the term's latest: a new dataset id
  return call(R.datasets, "POST", { email: fx.ERIN, params: t1, body: { dataset, importReport: { errors: [], warnings: [] }, inputs } });
};

test("POST …/datasets: inputs.<kind>.fileId and sourceFileId round-trip; a bad id is a 400; absent ids are not stored", async () => {
  fresh();
  const made = await postDataset({
    students: inputMeta({ fileId: "T0000000000000000042", sourceFileId: "fA1b2c3" }),
    exemptions: inputMeta({ filename: "Master sheet.xlsx", sourceFileId: "fA1b2c3" }),
    sections: inputMeta({ filename: "Conflict Sheets.xlsx" }),
  });
  ok(made, 201);
  assert.equal(made.json.created, true);
  const listed = await call(R.datasets, "GET", { email: fx.ED, params: t1 });
  ok(listed);
  const meta = listed.json.datasets.find((d) => d.id === made.json.datasetId);
  assert.equal(meta.inputs.students.fileId, "T0000000000000000042");
  assert.equal(meta.inputs.students.sourceFileId, "fA1b2c3");
  assert.equal(meta.inputs.exemptions.sourceFileId, "fA1b2c3");
  assert.ok(!("fileId" in meta.inputs.exemptions));
  assert.ok(!("fileId" in meta.inputs.sections) && !("sourceFileId" in meta.inputs.sections));
  const stored = env.db.read(`terms/t1/datasets/${made.json.datasetId}`);
  assert.deepEqual([stored.inputs.students.fileId, stored.inputs.students.sourceFileId], ["T0000000000000000042", "fA1b2c3"]);
  assert.ok(!("fileId" in stored.inputs.sections));
  for (const [field, value] of [
    ["fileId", "../x"],
    ["fileId", "a b"],
    ["fileId", ""],
    ["fileId", 12],
    ["fileId", "x".repeat(65)],
    ["sourceFileId", "archives/abc"],
  ]) {
    const bad = await postDataset({ students: inputMeta({ [field]: value }) }, ["93-801"]);
    assert.equal(bad.status, 400, `${field} ${JSON.stringify(value)}: ${bad.text}`);
    assert.equal(bad.json.error, `${field} must be a file id.`);
  }
  assert.equal(env.db.list("terms/t1/datasets").length, 2, "a refused dataset is not written");
});

// ---------- listTermRefs: the names Ask resolves ----------
test("listTermRefs: the caller's live terms as names (no head runs), memoized a minute, cleared by createTerm and patchTerm", async () => {
  fresh();
  const user = { uid: `uid-${fx.ERIN}`, email: fx.ERIN, role: "admin" };
  const refs = await listTermRefs(user);
  assert.deepEqual(new Set(refs.map((r) => r.id)), new Set(["t1", "t2", "tpast"]), "deleted t9 and another workspace's term are not listed");
  assert.deepEqual(refs[0], { id: "t1", name: "Fall 2027", season: "Fall", year: 2027, status: "open" });
  assert.deepEqual(Object.keys(refs[1]).sort(), ["id", "name", "season", "status", "year"]);
  assert.equal(refs.find((r) => r.id === "tpast").status, "final");
  // the editor of the same workspace sees the same list; a stranger sees none
  assert.deepEqual((await listTermRefs({ email: fx.ED })).map((r) => r.id), refs.map((r) => r.id));
  assert.deepEqual(await listTermRefs({ email: "stranger@school.edu" }), []);
  // memoized: a term written behind the store's back is not seen within the minute
  env.seed("terms/t3", { ...env.db.read("terms/t2"), name: "Fall 2024", year: 2024 });
  assert.equal((await listTermRefs(user)).length, 3);
  refs[0].name = "changed by the caller";
  assert.equal((await listTermRefs(user))[0].name, "Fall 2027", "the memo hands out copies");
  // createTerm clears it: the new term and the one seeded meanwhile both appear
  const made = await call(R.terms, "POST", { email: fx.ERIN, body: { season: "Fall", year: 2025, name: "Fall 2025", dataMode: "real", past: true } });
  ok(made, 201);
  const after = await listTermRefs(user);
  assert.deepEqual(new Set(after.map((r) => r.id)), new Set(["t1", "t2", "tpast", "t3", made.json.term.id]));
  assert.deepEqual(after.map((r) => r.year), [2027, 2026, 2026, 2025, 2024], "year descending, like listTerms");
  // patchTerm clears it: the archived term reads as archived at once
  ok(await call(R.term, "PATCH", { email: fx.ERIN, params: { termId: "t2" }, body: { status: "archived" } }));
  assert.equal((await listTermRefs(user)).find((r) => r.id === "t2").status, "archived");
  ok(await call(R.term, "PATCH", { email: fx.ERIN, params: { termId: "t3" }, body: { status: "deleted", confirmName: "Fall 2024" } }));
  assert.ok(!(await listTermRefs(user)).some((r) => r.id === "t3"), "a deleted term drops out");
});
