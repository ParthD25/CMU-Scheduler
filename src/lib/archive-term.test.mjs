// node --test src/lib/archive-term.test.mjs — documents per term (past years on file, part B): through the REAL
// /api/files route on the in-memory Firestore, GET ?termId= lists one term's documents only (another workspace's term
// is 404, a deleted term still lists, a bad id is 400, no folder sweep runs), and an uploaded workbook filed twice
// with the same bytes is one copy per term (source upload is content-addressed like a run's outputs; a person's own
// "Add a file" is not). Synthetic fixture only.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { assertChainOk, meter } = await import("./chain-test.mjs");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = { files: await route("files") };

const VIEWER = "vera@school.edu"; // read-only staff of ws1

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed(`access/${VIEWER}`, { role: "viewer", name: null, download: true, addedBy: fx.SUPER, addedAt: fx.past(10), updatedBy: fx.SUPER, updatedAt: fx.past(10) });
  env.seed(`workspaces/ws1/members/${VIEWER}`, { role: "editor", invitedBy: fx.ERIN, createdAt: fx.past(5) });
  env.seed(`users/${VIEWER}`, { personalWorkspaceId: null, workspaceIds: ["ws1"], createdAt: fx.past(5), updatedAt: fx.past(5) });
  for (const e of [fx.ERIN, fx.ED, fx.SUPER, VIEWER]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
}
const call = (method, opts) => fx.call(R.files, method, opts, env);
const list = (termId, email = fx.ERIN) => call("GET", { email, path: `/api/files?termId=${termId}` });
const ids = (r) => r.json.files.map((f) => f.id).sort();
const archives = () => env.db.list("archives");
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const master = Buffer.from("PK synthetic master workbook (no student in it)");
/** What auto-archive.ts archiveSchoolInputs posts for the Master workbook of a term. */
const uploadBody = (termId, bytes = master, extra = {}) => ({
  year: 2027,
  program: "BIDA",
  filename: "Fall-2027-BIDA-master_sheet-20271002-090000.xlsx",
  contentType: XLSX,
  data: bytes.toString("base64"),
  source: "upload",
  termId,
  kind: "master_sheet",
  inputHash: sha(bytes),
  ...extra,
});

test("GET /api/files?termId lists only that term's documents, with no folder sweep and no failures", async () => {
  fresh();
  // a Master workbook filed for Fall 2026 (t2) through the real POST, next to the fixture's two t1 workbooks
  const filed = await call("POST", { email: fx.ERIN, body: uploadBody("t2") });
  assert.equal(filed.status, 201, filed.text);
  const t2id = filed.json.file.id;

  const t1 = await list("t1");
  assert.equal(t1.status, 200, t1.text);
  assert.deepEqual(ids(t1), ["fbida", "fmam"]);
  assert.ok(t1.json.files.every((f) => f.termId === "t1"));
  assert.deepEqual([t1.json.workspaceId, t1.json.failures, t1.json.scrubbed], ["ws1", [], []]);

  const t2 = await list("t2");
  assert.deepEqual(ids(t2), [t2id]);
  assert.deepEqual([t2.json.files[0].source, t2.json.files[0].kind, t2.json.files[0].termId], ["upload", "master_sheet", "t2"]);

  // the unfiltered list still has every file of the workspace
  const all = await call("GET", { email: fx.ERIN });
  assert.deepEqual(ids(all), ["fbida", "fmam", t2id].sort());

  // a read: nothing written, and the terms were not swept (the sweep reads every term of the workspace)
  const m = await meter(env, () => list("t1"));
  assert.equal(m.result.status, 200);
  assert.deepEqual(m.written, []);
  assert.ok(m.reads <= 6, `${m.reads} reads for one term's documents (the access row, the term, the member row, the files; a sweep would read every term)`);
  console.log(`GET /api/files?termId: ${m.reads} reads, ${m.writes} writes`);

  // staff who can read the term read its documents: an editor and a read-only viewer alike
  assert.deepEqual(ids(await list("t1", fx.ED)), ["fbida", "fmam"]);
  assert.deepEqual(ids(await list("t1", VIEWER)), ["fbida", "fmam"]);
});

test("another workspace's term is 404, a deleted term still lists its documents, a bad id is 400", async () => {
  fresh();
  const other = await list("tother");
  assert.equal(other.status, 404, other.text);
  assert.equal(other.json.error, "Term not found.");

  const deleted = await list("t9"); // deleted in the fixture; its documents stay on record (allowDeleted)
  assert.equal(deleted.status, 200, deleted.text);
  assert.deepEqual(deleted.json.files, []);

  const missing = await list("nosuchterm");
  assert.equal(missing.status, 404, missing.text);

  const bad = await call("GET", { email: fx.ERIN, path: "/api/files?termId=..%2Fx" });
  assert.equal(bad.status, 400, bad.text);
  assert.equal(bad.json.error, "Invalid term id.");

  const empty = await call("GET", { email: fx.ERIN, path: "/api/files?termId=" });
  assert.equal(empty.status, 400, empty.text);

  // an outsider never sees a term's documents
  const outsider = await list("t1", "nobody@school.edu");
  assert.equal(outsider.status, 403, outsider.text);
});

test("an uploaded workbook filed again with the same bytes is one copy per term (unchanged: true, no new doc)", async () => {
  fresh();
  const before = archives().length;
  const first = await call("POST", { email: fx.ERIN, body: uploadBody("t1") });
  assert.equal(first.status, 201, first.text);
  assert.equal(first.json.unchanged, false);
  assert.equal(archives().length, before + 1);
  const logBefore = env.db.list("archive_log").length;

  // Convert pressed again on the same Master workbook: the copy on record answers, nothing is written
  const m = await meter(env, () => call("POST", { email: fx.ERIN, body: uploadBody("t1", master, { filename: "Fall-2027-BIDA-master_sheet-20271002-091500.xlsx" }) }));
  const again = m.result;
  assert.equal(again.status, 200, again.text);
  assert.equal(again.json.unchanged, true);
  assert.equal(again.json.file.id, first.json.file.id);
  assert.equal(again.json.file.filename, first.json.file.filename, "the copy on record keeps its own name");
  assert.equal(archives().length, before + 1, "no second doc");
  assert.equal(env.db.list("archive_log").length, logBefore, "no second log entry");
  assert.deepEqual(m.written, [], "nothing written for the repeat");

  // the same bytes in another term are that term's own copy (the lookup is term-scoped)
  const otherTerm = await call("POST", { email: fx.ERIN, body: uploadBody("t2") });
  assert.equal(otherTerm.status, 201, otherTerm.text);
  assert.notEqual(otherTerm.json.file.id, first.json.file.id);
  assert.equal(archives().length, before + 2);

  // other bytes in the same term are a new copy
  const changed = await call("POST", { email: fx.ERIN, body: uploadBody("t1", Buffer.from("PK another synthetic workbook")) });
  assert.equal(changed.status, 201, changed.text);
  assert.equal(archives().length, before + 3);

  // a person's own "Add a file" (source manual) is filed every time, hash or not
  const manual = await call("POST", { email: fx.ERIN, body: uploadBody("t1", master, { source: "manual" }) });
  assert.equal(manual.status, 201, manual.text);
  assert.equal(manual.json.unchanged, false);
  assert.equal(archives().length, before + 4);

  // and the term filter shows each term its own copies
  assert.deepEqual(ids(await list("t1")), ["fbida", "fmam", first.json.file.id, changed.json.file.id, manual.json.file.id].sort());
  assert.deepEqual(ids(await list("t2")), [otherTerm.json.file.id]);
});

test("a run's output keeps the run and version it was made from (round 10, F5): stored, listed, in the chain entry, no extra write", async () => {
  fresh();
  const { archiveFilename } = await import("./archive-naming.ts");
  const { entriesAfter, seqOf } = await import("./chain-test.mjs");
  const at = new Date("2026-10-27T16:00:00Z");
  // what auto-archive.ts archiveRunOutputs posts for the schedule of Run #1 v1
  const filename = archiveFilename({ termName: "Fall 2027", program: "All programs", kind: "schedule", originalName: "schedule_Fall_2027_run1.xlsx", at, runNumber: 1, versionNumber: 1 });
  assert.equal(filename, "Fall-2027-All-programs-schedule-r1v1-20261027-120000.xlsx");
  const output = (extra = {}) => ({
    year: 2027,
    program: "All programs",
    filename,
    contentType: XLSX,
    data: Buffer.from("PK synthetic schedule").toString("base64"),
    source: "run",
    termId: "t1",
    runId: "r1",
    kind: "schedule.xlsx",
    versionId: "v1",
    versionNumber: 1,
    ...extra,
  });
  // one filing first, so both measured calls below find the same warm caches (access row, workspaces)
  assert.equal((await call("POST", { email: fx.ERIN, body: output({ data: Buffer.from("PK warm").toString("base64") }) })).status, 201);
  const since = seqOf(env);
  const m = await meter(env, () => call("POST", { email: fx.ERIN, body: output() }));
  assert.equal(m.result.status, 201, m.result.text);
  const file = m.result.json.file;
  assert.deepEqual([file.versionId, file.versionNumber, file.filename], ["v1", 1, filename]);
  const doc = env.db.read(`archives/${file.id}`);
  assert.deepEqual([doc.versionId, doc.versionNumber], ["v1", 1]);
  const entry = entriesAfter(env, since).find((e) => e.type === "workspace.file_filed");
  assert.deepEqual([entry.target.runId, entry.target.versionId, entry.details.versionNumber], ["r1", "v1", 1]);
  const listed = (await list("t1")).json.files.find((f) => f.id === file.id);
  assert.deepEqual([listed.versionId, listed.versionNumber], ["v1", 1], "the Files list and History › Documents see it");

  // the same filing without a version (an older tab) writes the same documents: the version rides on the same writes
  const plain = await meter(env, () => call("POST", { email: fx.ERIN, body: output({ versionId: undefined, versionNumber: undefined, data: Buffer.from("PK other").toString("base64") }) }));
  assert.equal(plain.result.status, 201, plain.result.text);
  assert.deepEqual([plain.result.json.file.versionId, plain.result.json.file.versionNumber], [null, null]);
  assert.equal(plain.writes, m.writes, `${plain.writes} writes without the version, ${m.writes} with it`);
  assert.equal(plain.reads, m.reads, "and no extra read");
  const plainEntry = entriesAfter(env, since).filter((e) => e.type === "workspace.file_filed").at(-1);
  assert.equal("versionId" in plainEntry.target, false);
  assert.equal("versionNumber" in plainEntry.details, false);

  // a version that isn't one is dropped, never a refusal: the file is still filed
  for (const odd of [{ versionId: "v/1" }, { versionNumber: 0 }, { versionNumber: "1" }, { runId: undefined }]) {
    const r = await call("POST", { email: fx.ERIN, body: output({ ...odd, data: Buffer.from(`PK ${JSON.stringify(odd)}`).toString("base64") }) });
    assert.equal(r.status, 201, `${JSON.stringify(odd)}: ${r.text}`);
    assert.deepEqual([r.json.file.versionId, r.json.file.versionNumber], [null, null], JSON.stringify(odd));
  }
  assertChainOk(env);
});

test("a run's output is filed once per version (round 10 review): another run or version with the same content is its own copy, the same version re-filed is not", async () => {
  fresh();
  const { archiveFilename, archiveInputKey } = await import("./archive-naming.ts");
  const { latestTermArchiveFile } = await import("./archive.ts");
  const { seqOf } = await import("./chain-test.mjs");
  const at = new Date("2026-10-27T16:00:00Z");
  // what auto-archive.ts archiveRunOutputs posts for BIDA's advisor workbook when a run is marked final: Run #3 v5,
  // then Run #4 v1 (History › New draft from FINAL, marked final with no change: the same dataset, settings and
  // assignments, so every input but the version is the same)
  const inputs = {
    datasetId: "d1",
    dataset: null,
    assignments: [["x00000001", "95-703", "95-703 A", false]],
    unplaced: [],
    settings: { seed: 7 },
    programs: ["BIDA", "MISM"],
    file: "advisor_BIDA.xlsx",
    program: "BIDA",
    runStatus: "final",
    practice: false,
    termName: "Fall 2027",
  };
  const output = (runId, runNumber, versionId, versionNumber) => ({
    year: 2027,
    program: "BIDA",
    filename: archiveFilename({ termName: "Fall 2027", program: "BIDA", kind: "advisor_BIDA", originalName: "advisor_BIDA.xlsx", final: true, at, runNumber, versionNumber }),
    contentType: XLSX,
    data: Buffer.from("PK synthetic BIDA advisor workbook").toString("base64"),
    source: "run",
    termId: "t1",
    runId,
    kind: "advisor_BIDA.xlsx",
    versionId,
    versionNumber,
    inputHash: sha(archiveInputKey({ ...inputs, versionId })),
  });
  const before = archives().length;
  const old = await call("POST", { email: fx.ERIN, body: output("r3", 3, "v5", 5) });
  assert.equal(old.status, 201, old.text);
  const next = await call("POST", { email: fx.ERIN, body: output("r4", 4, "v1", 1) });
  assert.equal(next.status, 201, next.text);
  assert.equal(next.json.unchanged, false, "another version is filed anew");
  assert.notEqual(next.json.file.id, old.json.file.id);
  assert.equal(archives().length, before + 2);
  assert.deepEqual([next.json.file.runId, next.json.file.versionId, next.json.file.versionNumber], ["r4", "v1", 1]);
  assert.match(next.json.file.filename, /-r4v1-/, "named for its own run and version");
  // round 2 audit (2026-10-31): a run's output posted by the browser is filed for staff only (was: the advisor view's
  // workbook); the advisor's is the copy the server generates (advisor-workbook-trust.test.mjs), so neither is served
  env.seed("terms/t1/runs/r4", { ...env.db.read("terms/t1/runs/r1"), number: 4 });
  assert.equal(await latestTermArchiveFile("ws1", "t1", "BIDA", "advisor_BIDA.xlsx", "r4"), null);
  assert.deepEqual([env.db.read(`archives/${old.json.file.id}`).latest, env.db.read(`archives/${next.json.file.id}`).generated], [false, null]);

  // the same version filed again (a reload, Mark final pressed again): the copy on record answers, no new copy
  const since = seqOf(env);
  const logBefore = env.db.list("archive_log").length;
  const again = await call("POST", { email: fx.ERIN, body: output("r4", 4, "v1", 1) });
  assert.equal(again.status, 200, again.text);
  assert.equal(again.json.unchanged, true);
  assert.equal(again.json.file.id, next.json.file.id);
  assert.equal(archives().length, before + 2, "no third doc");
  assert.equal(env.db.list("archive_log").length, logBefore, "no log entry");
  assert.equal(seqOf(env), since, "no chain entry");
  assertChainOk(env);
});

// round 10 stream L
test("round 10 (L5): a term with more than 500 files moves in batches under 500, reads the workspace's files once, and a second pass writes nothing", async () => {
  fresh();
  const { forgetArchiveRepair, markTermArchives, repairTermArchiveFolders } = await import("./archive.ts");
  const fileDoc = (i, extra = {}) => ({
    year: 2028,
    program: "BIDA",
    filename: `Fall-2028-BIDA-schedule-${i}.xlsx`,
    contentType: XLSX,
    size: 3,
    source: "run",
    kind: "schedule.xlsx",
    termId: "t9",
    runId: "r1",
    workspaceId: "ws1",
    storagePath: "",
    backend: "firestore",
    latest: false,
    deleted: false,
    termStatus: "open",
    createdBy: fx.ERIN,
    createdAt: fx.past(3),
    inputHash: "",
    ...extra,
  });
  for (let i = 0; i < 1_100; i++) env.seed(`archives/big${String(i).padStart(4, "0")}`, fileDoc(i));
  env.seed("archives/oldnamed", fileDoc("old", { termId: "" })); // filed before files named their term: matched by name
  env.seed("archives/gone", fileDoc("gone", { termId: "", deleted: true })); // deleted and unnamed: left alone
  // Fall 2026 (t2) archived, with two files of its own
  env.seed("terms/t2", { ...env.db.read("terms/t2"), status: "archived" });
  for (const i of [0, 1]) env.seed(`archives/fall26-${i}`, fileDoc(i, { year: 2026, filename: `Fall-2026-BIDA-schedule-${i}.xlsx`, termId: "t2" }));
  const ws1Files = () => env.db.list("archives").filter((f) => f.workspaceId === "ws1").length;
  // a Firestore batch takes at most 500 writes: the fake refuses more, as the real one does
  const sizes = [];
  const realBatch = env.db.batch.bind(env.db);
  env.db.batch = () => {
    const b = realBatch();
    const commit = b.commit.bind(b);
    b.commit = async () => {
      assert.ok(b.ops.length <= 500, `a batch of ${b.ops.length} writes`);
      sizes.push(b.ops.length);
      return commit();
    };
    return b;
  };

  const moved = await meter(env, () => markTermArchives("ws1", "t9", "deleted", "Fall 2028"));
  assert.equal(moved.result, 1_101, "the term's 1,100 files and the one named after it");
  assert.deepEqual(sizes, [450, 450, 201]);
  assert.equal(moved.reads, ws1Files(), "one read of the workspace's files (it was the term's files, then all of them again)");
  assert.equal(moved.writes, 1_101);
  const big = env.db.read("archives/big0000");
  assert.deepEqual([big.termStatus, big.program, big.programBefore, big.termId], ["deleted", "Deleted-terms", "BIDA", "t9"]);
  assert.deepEqual([env.db.read("archives/oldnamed").termId, env.db.read("archives/oldnamed").termStatus], ["t9", "deleted"]);
  assert.equal(env.db.read("archives/gone").termStatus, "open", "a deleted file with no term is not claimed");
  assert.equal(env.db.read("archives/fbida").termStatus, "open", "another term's files stay");

  // again (the hourly sweep): nothing to move, nothing written
  sizes.length = 0;
  const again = await meter(env, () => markTermArchives("ws1", "t9", "deleted", "Fall 2028"));
  assert.deepEqual([again.result, again.writes, sizes], [0, 0, []]);

  // the sweep over the archived t2 and the deleted t9 reads the workspace's files once for both
  forgetArchiveRepair("ws1");
  const terms = env.db.list("terms").filter((t) => t.workspaceId === "ws1").length;
  const sweep = await meter(env, () => repairTermArchiveFolders("ws1"));
  assert.equal(sweep.reads, terms + ws1Files(), "the terms, then the files once");
  assert.equal(sweep.writes, 2, "only t2's two files moved");
  assert.deepEqual([env.db.read("archives/fall26-0").program, env.db.read("archives/fall26-0").termStatus], ["Archived · Fall 2026", "archived"]);
  env.db.batch = realBatch;
});
