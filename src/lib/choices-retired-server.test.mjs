// node --test src/lib/choices-retired-server.test.mjs. 2026-11-21 (the owner, "Stop applying them"): every course pick
// stored before this change was saved under the retired blocking "which default" question and has no override mark, so
// none applies; a pick saved through the optional override from now on carries `override: true`, which only the
// server's save path writes, and applies. Through the REAL choices, runs and terms routes on the in-memory Firestore
// (which refuses a read after a write in a transaction): the answer splits them, a build never reads an old pick, a
// request can never set the mark, the chain and History rows say which kind each one was, undo clears an old pick, and
// a new term takes the overrides only. Synthetic ids only.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { assertChainOk, entriesAfter, seqOf } = await import("./chain-test.mjs");
const { applyChoices } = await import("./choices.ts");
const { getChoicesIn } = await import("./store.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  choices: await route("terms/[termId]/choices"),
  runs: await route("terms/[termId]/runs"),
  run: await route("terms/[termId]/runs/[runId]"),
  terms: await route("terms"),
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
const ok = (r, status = 200) => assert.equal(r.status, status, `${r.status} ${r.text.slice(0, 300)}`);
const post = (body, email = fx.ERIN) => call(R.choices, "POST", { email, params: t1, body });
const getState = async () => {
  const r = await call(R.choices, "GET", { email: fx.ERIN, params: t1 });
  ok(r);
  return r.json;
};

const DB = { id: "BIDA|95-703+95-704", program: "BIDA", courses: ["95-703", "95-704"] };
const PY = { id: "BIDA|90-819+95-888", program: "BIDA", courses: ["90-819", "95-888"] };
const docOf = (itemId, termId = "t1") => `terms/${termId}/choice_decisions/${createHash("sha256").update(itemId).digest("hex").slice(0, 32)}`;
/** A pick as the server stored one before 2026-11-21 (the old question's save path): no override mark. */
function seedOld(it, pick, termId = "t1") {
  env.db.seed(docOf(it.id, termId), { itemId: it.id, program: it.program, courses: it.courses, pick, decidedBy: fx.ERIN, decidedAt: fx.past(3), scope: "item" });
}
const auditRows = (termId = "t1") => env.db.list(`terms/${termId}/audit`);
const lastRow = (action, termId = "t1") => auditRows(termId).filter((x) => x.action === action).sort((a, b) => String(a.id).localeCompare(String(b.id))).at(-1);
const runBody = () => ({ kind: "engine", datasetId: "ds1", settings: {}, programs: [], baseRunId: "r1", assignments: fx.assignments(), unplaced: fx.unplaced(), summary: fx.SUMMARY });

test("an old pick is answered under `retired`, never under `decisions`: no page, not even one loaded before the change, builds on it", async () => {
  fresh();
  ok(await post({ action: "sync", items: [DB, PY] }));
  seedOld(DB, "95-704");
  ok(await post({ action: "set", picks: [{ itemId: PY.id, pick: "95-888" }], scope: "item" }));
  const s = await getState();
  assert.deepEqual(s.decisions.map((d) => [d.itemId, d.pick, d.override]), [[PY.id, "95-888", true]], "the override only");
  assert.deepEqual(s.retired.map((d) => [d.itemId, d.pick, d.override]), [[DB.id, "95-704", undefined]], "the old pick, kept and shown");
  // the list every page applies writes the override and nothing for the old pick; a caller that passed the old pick in
  // anyway writes nothing for it either (applyChoices reads the mark itself)
  const ds = { v: 1, sections: [], students: [{ andrewId: "x00000001", program: "BIDA" }], programs: [{ name: "BIDA", coreCourses: [], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" }], exemptions: {}, placements: {}, placementGroups: [] };
  for (const decisions of [s.decisions, [...s.decisions, ...s.retired]]) {
    const out = applyChoices(ds, s.items, decisions);
    assert.deepEqual(out.placementGroups.map((g) => g.courses), [PY.courses], "a group for the override only");
    assert.deepEqual(Object.values(out.placements.x00000001), ["95-888"]);
  }
  // the room-decision write works the build's dataset out again from the same reads (room-decisions-store.ts)
  const inTx = await env.db.runTransaction((tx) => getChoicesIn(tx, "t1"));
  assert.deepEqual(inTx.decisions.map((d) => d.itemId), [PY.id]);
  assert.equal(inTx.retired, undefined);
});

test("only the server writes the override mark: a request's own `override`, `decidedBy` or `decidedAt` is never read", async () => {
  fresh();
  ok(await post({ action: "sync", items: [DB, PY] }));
  seedOld(DB, "95-704");
  const since = seqOf(env);
  // a forged body: the old pick "re-marked" without a new pick is impossible (set always writes a fresh pick), and the
  // fields a browser adds are ignored
  ok(await post({ action: "set", override: false, scope: "item", picks: [{ itemId: DB.id, pick: "95-703", override: false, decidedBy: "mallory@school.edu", decidedAt: "2020-01-01T00:00:00Z" }] }));
  const stored = env.db.read(docOf(DB.id));
  assert.equal(stored.override, true);
  assert.equal(stored.pick, "95-703");
  assert.equal(stored.decidedBy, fx.ERIN);
  // review (2026-11-21): the server's own Timestamp (a stored string has no toDate, and would pass a bare notEqual)
  assert.equal(typeof stored.decidedAt?.toDate, "function", "decidedAt is the server's Timestamp, not the request's string");
  assert.notEqual(stored.decidedAt.toDate().toISOString(), "2020-01-01T00:00:00.000Z");
  assert.deepEqual(Object.keys(stored).sort(), ["courses", "decidedAt", "decidedBy", "itemId", "override", "pick", "program", "scope"]);
  // the record says the pick it replaced was an old one (never applied)
  const [entry] = entriesAfter(env, since);
  assert.equal(entry.type, "schedule.choices_set");
  assert.equal(entry.details.override, true);
  assert.deepEqual(entry.details.picks, [{ itemId: DB.id, program: "BIDA", pick: "95-703", previous: "95-704", previousRetired: true }]);
  const row = lastRow("choice_set");
  assert.deepEqual(
    [row.meta.pick, row.meta.override, row.meta.previous, row.meta.previousRetired, row.meta.scope],
    ["95-703", true, "95-704", true, "item"],
  );
  const s = await getState();
  assert.deepEqual(s.decisions.map((d) => [d.itemId, d.pick]), [[DB.id, "95-703"]], "picked again: it now applies");
  assert.deepEqual(s.retired, []);
  // one pick for every program with the same choice is an override too; replacing an override names no old pick
  const since2 = seqOf(env);
  ok(await post({ action: "set", scope: "same", picks: [{ itemId: DB.id, pick: "95-704" }, { itemId: PY.id, pick: "ANY" }] }));
  const [entry2] = entriesAfter(env, since2);
  assert.deepEqual(entry2.details.picks, [
    { itemId: DB.id, program: "BIDA", pick: "95-704", previous: "95-703" },
    { itemId: PY.id, program: "BIDA", pick: "ANY", previous: null },
  ]);
  assert.equal(env.db.read(docOf(PY.id)).override, true);
  assert.equal(env.db.read(docOf(PY.id)).scope, "same");
  assertChainOk(env);
});

test("a Convert keeps an old pick on a listed choice as an old pick (counted `retired`, never `kept`), and drops it with its choice", async () => {
  fresh();
  ok(await post({ action: "sync", items: [DB, PY] }));
  seedOld(DB, "95-704");
  ok(await post({ action: "set", picks: [{ itemId: PY.id, pick: "90-819" }], scope: "item" }));
  const since = seqOf(env);
  ok(await post({ action: "sync", items: [DB, PY] }));
  assert.equal(env.db.read(docOf(DB.id)).override, undefined, "a sync never marks an old pick");
  let s = await getState();
  assert.deepEqual([s.lastSync.kept, s.lastSync.reopened, s.lastSync.dropped, s.lastSync.retired], [1, 0, 0, 1]);
  assert.deepEqual(s.retired.map((d) => d.itemId), [DB.id]);
  const [entry] = entriesAfter(env, since);
  assert.deepEqual([entry.details.what, entry.details.kept, entry.details.retired, entry.details.dropped], ["choices_synced", 1, 1, 0]);
  assert.equal(lastRow("choices_synced").meta.retired, 1);
  // the choice is gone from the files: the old pick goes with it
  ok(await post({ action: "sync", items: [PY] }));
  assert.equal(env.db.read(docOf(DB.id)), undefined);
  s = await getState();
  assert.deepEqual([s.lastSync.kept, s.lastSync.dropped, s.lastSync.retired], [1, 1, 0]);
  assert.deepEqual(s.retired, []);
});

test("undo clears an old pick and the record says it never applied; an override's undo reads as before", async () => {
  fresh();
  ok(await post({ action: "sync", items: [DB, PY] }));
  seedOld(DB, "95-704");
  ok(await post({ action: "set", picks: [{ itemId: PY.id, pick: "95-888" }], scope: "item" }));
  const since = seqOf(env);
  ok(await post({ action: "undo", itemIds: [DB.id] }));
  assert.equal(env.db.read(docOf(DB.id)), undefined);
  const [entry] = entriesAfter(env, since);
  assert.equal(entry.type, "schedule.choices_undone");
  assert.deepEqual(entry.details.items, [{ itemId: DB.id, program: "BIDA", pick: "95-704", retired: true }]);
  assert.deepEqual([lastRow("choice_undone").meta.pick, lastRow("choice_undone").meta.retired], ["95-704", true]);
  const since2 = seqOf(env);
  ok(await post({ action: "undo", itemIds: [PY.id] }));
  const [entry2] = entriesAfter(env, since2);
  assert.deepEqual(entry2.details.items, [{ itemId: PY.id, program: "BIDA", pick: "95-888" }]);
  assert.equal(lastRow("choice_undone").meta.retired, undefined);
  const s = await getState();
  assert.deepEqual([s.decisions, s.retired], [[], []]);
  assertChainOk(env);
});

test("Clear the old picks (`retiredOnly`) never clears an override, one a colleague made since the page loaded included", async () => {
  fresh();
  ok(await post({ action: "sync", items: [DB, PY] }));
  seedOld(DB, "95-704");
  seedOld(PY, "95-888");
  // the page listed both as old picks; meanwhile a colleague picks PY again through the override
  ok(await post({ action: "set", picks: [{ itemId: PY.id, pick: "90-819" }], scope: "item" }, fx.ED));
  const since = seqOf(env);
  ok(await post({ action: "undo", itemIds: [DB.id, PY.id], retiredOnly: true }));
  assert.equal(env.db.read(docOf(DB.id)), undefined, "the old pick is cleared");
  assert.deepEqual([env.db.read(docOf(PY.id)).pick, env.db.read(docOf(PY.id)).override], ["90-819", true], "the override stays");
  const [entry] = entriesAfter(env, since);
  assert.deepEqual(entry.details.items, [{ itemId: DB.id, program: "BIDA", pick: "95-704", retired: true }]);
  // only overrides left: nothing to clear, nothing written or logged
  const nothing = seqOf(env);
  ok(await post({ action: "undo", itemIds: [PY.id], retiredOnly: true }));
  assert.equal(seqOf(env), nothing);
  assert.equal(env.db.read(docOf(PY.id)).pick, "90-819");
  // the switch is true or false
  const bad = await post({ action: "undo", itemIds: [PY.id], retiredOnly: "yes" });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /retiredOnly must be true or false/);
  assert.equal(env.db.read(docOf(PY.id)).pick, "90-819", "nothing written by a refused undo");
  assertChainOk(env);
});

test("a new term takes the overrides and leaves the old picks behind, and says how many it left", async () => {
  fresh();
  ok(await post({ action: "sync", items: [DB, PY] }));
  seedOld(DB, "95-704");
  ok(await post({ action: "set", picks: [{ itemId: PY.id, pick: "ANY" }], scope: "item" }));
  const since = seqOf(env);
  const r = await call(R.terms, "POST", { email: fx.ERIN, body: { season: "Spring", year: 2028, dataMode: "real", copyFromTermId: "t1" } });
  ok(r, 201);
  const id = r.json.term.id;
  const copied = env.db.list(`terms/${id}/choice_decisions`);
  assert.deepEqual(copied.map((d) => [d.itemId, d.pick, d.override]), [[PY.id, "ANY", true]], "the override only, still marked");
  assert.equal(env.db.read(docOf(DB.id, id)), undefined, "the old pick is not copied");
  assert.deepEqual(env.db.read(`terms/${id}/choices/items`).items.map((i) => i.id), [DB.id, PY.id], "the choices themselves are");
  const created = entriesAfter(env, since).find((e) => e.type === "term.created");
  assert.deepEqual([created.details.copiedChoices, created.details.retiredChoicesNotCopied], [1, 1]);
  const row = lastRow("term_created", id);
  assert.deepEqual([row.meta.copiedChoices, row.meta.retiredChoicesNotCopied], [1, 1]);
  assert.equal(r.json.term.copiedChoices, 1);
  // the new term answers the override under `decisions` and holds no old pick
  const g = await call(R.choices, "GET", { email: fx.ERIN, params: { termId: id } });
  ok(g);
  assert.deepEqual([g.json.decisions.map((d) => d.itemId), g.json.retired], [[PY.id], []]);
  // a source with no old pick: nothing named
  fresh();
  ok(await post({ action: "sync", items: [PY] }));
  ok(await post({ action: "set", picks: [{ itemId: PY.id, pick: "90-819" }], scope: "item" }));
  const since2 = seqOf(env);
  const r2 = await call(R.terms, "POST", { email: fx.ERIN, body: { season: "Spring", year: 2028, dataMode: "real", copyFromTermId: "t1" } });
  ok(r2, 201);
  const created2 = entriesAfter(env, since2).find((e) => e.type === "term.created");
  assert.equal(created2.details.copiedChoices, 1);
  assert.equal("retiredChoicesNotCopied" in created2.details, false);
  assertChainOk(env);
});

test("a build and Mark final never wait on or read an old pick", async () => {
  fresh();
  ok(await post({ action: "sync", items: [DB] }));
  seedOld(DB, "95-704");
  ok(await call(R.runs, "POST", { email: fx.ERIN, params: t1, body: runBody() }), 201);
  // Mark final on the term's seeded run (the build above is a practice run: no exemptions file)
  fresh();
  ok(await post({ action: "sync", items: [DB] }));
  seedOld(DB, "95-704");
  const version = env.db.read("terms/t1/runs/r1").headVersionId;
  ok(await call(R.run, "PATCH", { email: fx.ERIN, params: { termId: "t1", runId: "r1" }, body: { status: "final", baseVersionId: version } }));
  assert.equal(env.db.read("terms/t1").status, "final");
  assert.equal(env.db.read(docOf(DB.id)).override, undefined, "neither marks it");
});
