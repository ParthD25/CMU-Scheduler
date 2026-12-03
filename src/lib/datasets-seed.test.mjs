// node --test src/lib/datasets-seed.test.mjs — 2026-11-06 (the Builder's live QA, Set B): the Master sheet's section
// cells are stored with the checked dataset, through the REAL dataset routes on the in-memory Firestore. POST
// …/datasets with `masterSeed` keeps it gzipped on the dataset document (as the tables are) and GET …/datasets/{id}
// reads it back as `masterSeed`; a dataset posted without one reads back without; an oversized or malformed seed is a
// 400 that names the row; and a derived dataset (the picks written in, built just before a run) carries its base
// dataset's seed, so the build that follows it still seeds. Before this, the rows lived only in the Upload page's memory
// and a first build from the Build page or the Dashboard skipped the letters. Synthetic fixture only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { MASTER_SEED_MAX } = await import("./store.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  datasets: await route("terms/[termId]/datasets"),
  dataset: await route("terms/[termId]/datasets/[datasetId]"),
};

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  for (const e of [fx.ERIN, fx.ED]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
}
/** The Students tab's section cells as Upload posts them: one [andrewId, course, sectionKey] per cell. */
const SEED = [
  ["x00000001", "95-703", "95-703 A"],
  ["x00000001", "95-891", "95-891 A"],
  ["x00000002", "95-703", "95-703 B"],
  ["x00000101", "93-801", "93-801 A"],
];
/** A checked dataset as Upload saves it after a convert (its tables differ from the seeded ds1, so a new document). */
const checked = (extra = {}) => ({ dataset: { ...fx.dataset(), students: [...fx.dataset().students, { andrewId: "x00000005", program: "BIDA", name: "New Student" }] }, importReport: { errors: [], warnings: [] }, inputs: {}, ...extra });
const post = (body, email = fx.ERIN) => fx.call(R.datasets, "POST", { email, params: { termId: "t1" }, body }, env);
const get = (id, email = fx.ERIN) => fx.call(R.dataset, "GET", { email, params: { termId: "t1", datasetId: id } }, env);
const stored = (id) => env.db.read(`terms/t1/datasets/${id}`);

test("POST …/datasets with masterSeed stores it gzipped on the dataset document and GET reads it back; the term's latest is it", async () => {
  fresh();
  const saved = await post(checked({ masterSeed: SEED }));
  assert.equal(saved.status, 201, saved.text);
  const { datasetId } = saved.json;
  const doc = stored(datasetId);
  assert.ok(doc.seed instanceof Uint8Array, "the seed is stored as bytes, like the tables (blob)");
  assert.deepEqual(JSON.parse(gunzipSync(doc.seed).toString("utf8")), SEED, "gzipped JSON of the rows");
  assert.equal(env.db.read("terms/t1").latestDatasetId, datasetId);
  const read = await get(datasetId);
  assert.equal(read.status, 200, read.text);
  assert.deepEqual(read.json.masterSeed, SEED);
  assert.ok(!("seed" in read.json) && !("blob" in read.json), "the gzipped fields stay out of the meta");
  assert.equal(read.json.dataset.students.length, 7);
  // the audit row counts the rows
  const row = env.db.list("terms/t1/audit").find((a) => a.action === "dataset_uploaded" && a.meta?.datasetId === datasetId);
  assert.ok(row, "dataset_uploaded is audited");
  // the editor reads it too
  const asEd = await get(datasetId, fx.ED);
  assert.deepEqual(asEd.json.masterSeed, SEED);
});

test("PR #131 review (Codex): the seed is part of the dataset's identity, so a corrected letter with the same tables is saved as a new dataset", async () => {
  fresh();
  const first = await post(checked({ masterSeed: SEED }));
  assert.equal(first.status, 201, first.text);
  // the same tables, one Master letter corrected: a new dataset, its seed stored, the term's latest moves to it
  const corrected = SEED.map((row, i) => (i === 0 ? [row[0], row[1], `${row[1]} B`] : row));
  const second = await post(checked({ masterSeed: corrected }));
  assert.equal(second.status, 201, second.text);
  assert.notEqual(second.json.datasetId, first.json.datasetId, "the old id would have kept the old letter locked");
  assert.deepEqual((await get(second.json.datasetId)).json.masterSeed, corrected);
  assert.equal(env.db.read("terms/t1").latestDatasetId, second.json.datasetId);
  // the same tables and the same seed again: the same dataset, no change
  const again = await post(checked({ masterSeed: corrected }));
  assert.equal(again.json.datasetId, second.json.datasetId);
  assert.equal(again.json.created, false);
  // without a seed the id is the tables' alone (stored terms from before the field keep their ids)
  const bare = await post(checked({}));
  assert.notEqual(bare.json.datasetId, first.json.datasetId);
  assert.equal(bare.json.datasetId, (await post(checked({}))).json.datasetId);
});

test("a dataset posted without a seed reads back without one; the seeded ds1 from before the field has none either", async () => {
  fresh();
  const saved = await post(checked());
  assert.equal(saved.status, 201, saved.text);
  assert.ok(!("seed" in stored(saved.json.datasetId)), "no seed field on the document");
  const read = await get(saved.json.datasetId);
  assert.equal(read.status, 200);
  assert.ok(!("masterSeed" in read.json), "absent, not an empty list, when none");
  const old = await get("ds1");
  assert.equal(old.status, 200);
  assert.ok(!("masterSeed" in old.json));
  // an empty list is the same as none
  const empty = await post({ ...checked(), masterSeed: [], dataset: { ...checked().dataset, students: fx.dataset().students } });
  assert.equal(empty.status, 201, empty.text);
  assert.ok(!("seed" in stored(empty.json.datasetId)));
});

test("an oversized or malformed seed is refused with a 400 that names the problem, and nothing is saved", async () => {
  fresh();
  const before = env.db.list("terms/t1/datasets").length;
  const cases = [
    [Array.from({ length: MASTER_SEED_MAX + 1 }, (_, i) => [`x${String(i).padStart(8, "0")}`, "95-703", "95-703 A"]), `masterSeed must be a list of at most ${MASTER_SEED_MAX} items.`],
    ["x00000001,95-703,95-703 A", `masterSeed must be a list of at most ${MASTER_SEED_MAX} items.`],
    [[["x00000001", "95-703"]], "masterSeed[0] must be [andrewId, course, sectionKey]."],
    [[["x00000001", "95-703", "95-703 A"], { andrewId: "x00000002" }], "masterSeed[1] must be [andrewId, course, sectionKey]."],
    [[["x00000001", 703, "95-703 A"]], "masterSeed[0] course must be text of 1–40 characters."],
    [[["x00000001", "95-703", "A".repeat(61)]], "masterSeed[0] sectionKey must be text of 1–60 characters."],
    [[["", "95-703", "95-703 A"]], "masterSeed[0] andrewId must be text of 1–40 characters."],
  ];
  for (const [masterSeed, error] of cases) {
    const res = await post(checked({ masterSeed }));
    assert.equal(res.status, 400, res.text);
    assert.equal(res.json.error, error);
  }
  assert.equal(env.db.list("terms/t1/datasets").length, before, "nothing was saved");
  assert.equal(env.db.read("terms/t1").latestDatasetId, "ds1");
});

test("a derived dataset (the picks written in) carries its base dataset's seed, so the build that follows it still seeds", async () => {
  fresh();
  const base = await post(checked({ masterSeed: SEED }));
  assert.equal(base.status, 201, base.text);
  const baseId = base.json.datasetId;
  // the browser's derived body (build-choices.ts datasetWithChoices): the tables with the picks, no seed of its own
  const withPicks = { ...checked().dataset, placements: { x00000001: { "95-703": "95-703 A" } } };
  const derived = await post({ dataset: withPicks, importReport: { errors: [], warnings: [] }, inputs: {}, derived: true, baseDatasetId: baseId });
  assert.equal(derived.status, 201, derived.text);
  const derivedId = derived.json.datasetId;
  assert.notEqual(derivedId, baseId);
  assert.deepEqual(stored(derivedId).seed, stored(baseId).seed, "the base's gzipped seed, copied");
  const read = await get(derivedId);
  assert.equal(read.status, 200, read.text);
  assert.deepEqual(read.json.masterSeed, SEED);
  assert.equal(read.json.derived, true);
  assert.equal(read.json.baseDatasetId, baseId);
  assert.equal(env.db.read("terms/t1").latestDatasetId, baseId, "a derived dataset never becomes the latest");
  // a derived dataset of a base without a seed has none
  const bare = await post({ ...checked(), dataset: { ...checked().dataset, students: fx.dataset().students } });
  assert.equal(bare.status, 201, bare.text);
  const derivedBare = await post({ dataset: { ...fx.dataset(), placements: { x00000002: { "95-703": "95-703 B" } } }, importReport: { errors: [], warnings: [] }, inputs: {}, derived: true, baseDatasetId: bare.json.datasetId });
  assert.equal(derivedBare.status, 201, derivedBare.text);
  assert.ok(!("seed" in stored(derivedBare.json.datasetId)));
  assert.ok(!("masterSeed" in (await get(derivedBare.json.datasetId)).json));
  // PR #139 LOW 1: a client masterSeed on a derived dataset is ignored; the base's seed is stored. Other picks, so the
  // derived id is new and the post is really stored (the same id again returns before the seed is read: PR #154 review)
  const other = SEED.map((row, i) => (i === 0 ? [row[0], row[1], `${row[1]} B`] : row));
  const otherPicks = { ...checked().dataset, placements: { x00000003: { "95-703": "95-703 B" } } };
  const posted = await post({ dataset: otherPicks, importReport: { errors: [], warnings: [] }, inputs: {}, derived: true, baseDatasetId: baseId, masterSeed: other });
  assert.equal(posted.status, 201, posted.text);
  assert.equal(posted.json.created, true, "a new derived dataset, not the same one again");
  assert.deepEqual(stored(posted.json.datasetId).seed, stored(baseId).seed);
  assert.deepEqual((await get(posted.json.datasetId)).json.masterSeed, SEED);
});
