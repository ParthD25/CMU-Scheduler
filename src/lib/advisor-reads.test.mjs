// node --test src/lib/advisor-reads.test.mjs — round 4b: what an advisor page costs in Firestore reads (Spark: 50k a
// day), and what the request lists read back. Calls the REAL route handlers against the in-memory Firestore, whose
// `reads` counter bills like Firestore (one read per document a query returns, at least one per query; one per getAll
// ref), in a workspace that has grown: many filed documents per build and many terms kept, so cost that rises with
// either shows up here.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import "./ts-resolve.mjs";
import { Timestamp } from "firebase-admin/firestore";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { meter } = await import("./chain-test.mjs");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  advisor: await route("advisor"),
  term: await route("advisor/terms/[termId]"),
  files: await route("advisor/terms/[termId]/files/[program]"),
  requests: await route("advisor/terms/[termId]/requests"),
  staffRequests: await route("terms/[termId]/requests"),
};

const ANN = "ann@school.edu";
const BOB = "bob@school.edu";
const NEWEST = "newest@school.edu";
const t1 = { termId: "t1" };

let env;
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
/** Reads one call costs. */
async function cost(mod, method, opts) {
  env.db.reads = 0;
  const res = await call(mod, method, opts);
  return { res, reads: env.db.reads };
}

const KINDS = [
  ["s3_rosters.xlsx", "All programs"],
  ["schedule.xlsx", "All programs"],
  ["assignments.xlsx", "All programs"],
  ["conflict_sheets.xlsx", "All programs"],
  ["section_capacity.xlsx", "All programs"],
  ["advisor_BIDA.xlsx", "BIDA"],
  ["advisor_MAM.xlsx", "MAM"],
  ["cheat_sheet.xlsx", "BIDA"],
  ["cheat_sheet.xlsx", "MAM"],
];
const BUILDS = 4;
const OLD_TERMS = 12;

/** The fixture world plus what a few months of use leave behind: four earlier builds of t1 (every export filed each
 *  time, as auto-filing does), a newer BIDA copy of the head run and a deleted one, and a dozen older terms. */
function grownWorld() {
  env = installTestFirestore();
  fx.seedWorld(env);
  for (const e of [ANN, BOB, NEWEST, fx.ERIN]) forgetNoAccess(e);
  const file = env.db.read("archives/fmam");
  for (let b = 0; b < BUILDS; b++) {
    KINDS.forEach(([kind, program], k) => {
      env.seed(`archives/g${b}k${k}`, { ...file, kind, program, runId: `rold${b}`, filename: `Fall-2027-${program}-${kind}-${b}`, createdAt: fx.past(20 - b) });
    });
  }
  // filed with the round-4b code: the newest copy of a program's workbook carries latest: true
  env.seed("archives/fbidanew", { ...env.db.read("archives/fbida"), filename: "Fall-2027-BIDA-advisor_BIDA-NEWER.xlsx", createdAt: fx.past(1), latest: true });
  env.seed("archives/fbida", { ...env.db.read("archives/fbida"), latest: false }); // un-flagged when the newer copy was filed
  env.seed("archives/fbidadel", { ...env.db.read("archives/fbida"), filename: "deleted.xlsx", createdAt: fx.past(0.5), deleted: true });
  const term = env.db.read("terms/t2");
  for (let i = 0; i < OLD_TERMS; i++) {
    env.seed(`terms/old${i}`, { ...term, name: `Fall ${2010 + i}`, year: 2010 + i, status: i % 2 ? "archived" : "deleted" });
  }
}
const workspaceTermCount = () => env.db.list("terms").filter((t) => t.workspaceId === "ws1").length;

test("an advisor term page reads a handful of docs, however many files and terms the workspace keeps", async () => {
  grownWorld();
  assert.ok(env.db.list("archives").filter((f) => f.termId === "t1").length > 35);
  assert.ok(workspaceTermCount() > 15);
  // a pending request, so the request list (and its access check) is part of the page
  const made = await call(R.requests, "POST", { email: ANN, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons", runId: "r1", versionId: "v1" } });
  assert.equal(made.status, 201, made.text);

  const { res, reads } = await cost(R.term, "GET", { email: ANN, params: t1 });
  assert.equal(res.status, 200, res.text);
  // access row 1 + the granted term 1 + run, version, dataset 3 + own requests 1 + the flagged BIDA copy 1 + the
  // access check of the pending request. Before: every term of the workspace twice and every filed document of the
  // term (79 here).
  assert.ok(reads <= 10, `advisor term page cost ${reads} reads`);
  // still the right answers: the head run's newest live BIDA copy, the pending request unmarked
  assert.equal(res.json.files.BIDA.id, "fbidanew");
  assert.deepEqual(res.json.requests.map((r) => [r.student, r.requesterAccessRemoved]), [["x00000003", false]]);

  // the home (grant + terms): the access row and the granted term, not the workspace's term list
  const home = await cost(R.advisor, "GET", { email: ANN });
  assert.equal(home.res.status, 200);
  assert.deepEqual(home.res.json.terms.map((t) => t.id), ["t1"]);
  assert.ok(home.reads <= 2, `advisor home cost ${home.reads} reads`);
});

test("'newest term only' reads the workspace's term list once per request, not once per step", async () => {
  grownWorld();
  const n = workspaceTermCount();
  const made = await call(R.requests, "POST", { email: NEWEST, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons", runId: "r1", versionId: "v1" } });
  assert.equal(made.status, 201, made.text);
  const page = await cost(R.term, "GET", { email: NEWEST, params: t1 });
  assert.equal(page.res.status, 200, page.res.text);
  assert.ok(page.reads <= n + 9, `newest-only term page cost ${page.reads} reads (${n} terms)`);
  const home = await cost(R.advisor, "GET", { email: NEWEST });
  assert.deepEqual(home.res.json.terms.map((t) => t.id), ["t1"]);
  assert.ok(home.reads <= n + 1, `newest-only home cost ${home.reads} reads (${n} terms)`);
});

/** Round 2 audit (2026-10-31): a server-generated BIDA copy of `runId`/`versionId` with its bytes, as advisor-workbooks.ts
 *  files it (the only kind an advisor is served). */
function seedGenerated(id, text, { runId = "r1", runNumber = 1, versionId = "v1", versionNumber = 1, ...extra } = {}) {
  const bytes = Buffer.from(text);
  env.seed(`archives/${id}`, { ...env.db.read("archives/fbida"), filename: `${id}.xlsx`, size: bytes.length, createdAt: fx.past(0.1), ...fx.generatedCopy(bytes, { runId, runNumber, versionId, versionNumber }), ...extra });
  env.seed(`archive_blobs/${id}`, { contentType: "application/octet-stream", size: bytes.length, chunkCount: 1 });
  env.seed(`archive_blobs/${id}/parts/0`, { n: 0, data: bytes.toString("base64") });
}

test("the workbook: the head run's newest generated copy; another run's only when asked for by name, labelled older", async () => {
  grownWorld();
  // a DRAFT term (no finalRunId). Round 2 audit: another run's copy never stands in for the head run's unasked (the
  // old fallback served it as current); a copy filed later for an older run does not replace the head run's. Round 2
  // review (2026-10-31): the head run is #8 here, so run 7 is older (this test had run 7 older than head run #1, which
  // ?older=1 no longer serves: only runs numbered before the advisor's)
  env.seed("terms/t1/runs/r1", { ...env.db.read("terms/t1/runs/r1"), number: 8 });
  env.seed("terms/t1/runs/rold0", { ...env.db.read("terms/t1/runs/r1"), number: 7, headVersionId: "v3" });
  seedGenerated("g9late", "PK older run 7 v3", { runId: "rold0", runNumber: 7, versionId: "v3", versionNumber: 3 });
  let view = await call(R.term, "GET", { email: ANN, params: t1 });
  assert.equal(view.json.files.BIDA.id, "fbidanew");
  // the head run has no live BIDA copy (deleted under Files): nothing, and the download is "not produced yet"
  for (const id of ["fbida", "fbidanew"]) env.seed(`archives/${id}`, { ...env.db.read(`archives/${id}`), deleted: true });
  view = await call(R.term, "GET", { email: ANN, params: t1 });
  assert.equal(view.json.files.BIDA, null);
  const none = await call(R.files, "GET", { email: ANN, params: { termId: "t1", program: "BIDA" } });
  assert.equal(none.status, 404);
  assert.match(none.json.error, /No BIDA workbook has been produced for Fall 2027 yet/);
  // asked for by name: run 7's copy, its exact bytes, named and headed as older
  const older = await call(R.files, "GET", { email: ANN, params: { termId: "t1", program: "BIDA" }, path: "/api/advisor/terms/t1/files/BIDA?older=1" });
  assert.equal(older.status, 200, older.text);
  assert.equal(older.text, "PK older run 7 v3");
  assert.match(older.headers.get("content-disposition"), /^attachment; filename="OLDER-r7v3-g9late\.xlsx"; filename\*=UTF-8''/); // SEC-002: + filename*
  assert.equal(older.headers.get("x-workbook-older"), "r7v3");
  assert.equal(older.headers.get("content-type"), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  // another program's copies or another term's never stand in, asked for or not
  for (const { id, ...f } of env.db.list("archives")) if (f.kind === "advisor_BIDA.xlsx" && !f.deleted) env.seed(`archives/${id}`, { ...f, termId: "t2" });
  view = await call(R.term, "GET", { email: ANN, params: t1 });
  assert.equal(view.json.files.BIDA, null);
  assert.equal((await call(R.files, "GET", { email: ANN, params: { termId: "t1", program: "BIDA" }, path: "/api/x?older=1" })).status, 404);
});

test("the workbook after History › Restore (a head run with no copies): a couple of reads, however many other runs filed copies", async () => {
  grownWorld();
  const { latestTermArchiveFile } = await import("./archive.ts");
  for (let b = 0; b < 20; b++) env.seed(`archives/extra${b}`, { ...env.db.read("archives/fbida"), runId: `rmany${b}`, filename: `copy-${b}.xlsx`, createdAt: fx.past(30 + b) });
  env.seed("terms/t1/runs/rrestored", { ...env.db.read("terms/t1/runs/r1"), number: 2 });
  // restore: the new head run filed nothing: no copy (round 2 audit: never another run's), for the run read and one query
  env.db.reads = 0;
  assert.equal(await latestTermArchiveFile("ws1", "t1", "BIDA", "advisor_BIDA.xlsx", "rrestored"), null);
  assert.ok(env.db.reads <= 2, `restore case cost ${env.db.reads} reads`);
  // the head run's own copies: the newest live one, and nothing is written on the way (no flag to repair)
  env.db.reads = 0;
  const m = await meter(env, () => latestTermArchiveFile("ws1", "t1", "BIDA", "advisor_BIDA.xlsx", "r1"));
  assert.equal(m.result.id, "fbidanew");
  assert.deepEqual(m.written, []);
  assert.ok(m.reads <= 4, `head run case cost ${m.reads} reads`);
  env.db.seed("archives/fbidanew", { ...env.db.read("archives/fbidanew"), deleted: true });
  assert.equal((await latestTermArchiveFile("ws1", "t1", "BIDA", "advisor_BIDA.xlsx", "r1")).id, "fbida");
});

test("a workbook filed through POST /api/files is never the advisor's; the one the server generated is", async () => {
  grownWorld();
  const { createArchiveFile, latestTermArchiveFile } = await import("./archive.ts");
  const erin = { uid: "u-erin", email: fx.ERIN, role: "admin", advisor: null, advisorExpiredAt: null };
  const common = { year: 2027, program: "BIDA", source: "run", termId: "t1", runId: "r1", kind: "advisor_BIDA.xlsx", workspaceId: "ws1", versionId: "v1", versionNumber: 1 };
  // what the POST body becomes (no `generated`): filed for staff, never flagged, never served
  const posted = await createArchiveFile(erin, { ...common, filename: "Fall-2027-BIDA-advisor_BIDA-NEXT.xlsx", data: Buffer.from("PK next").toString("base64") });
  assert.equal(env.db.read(`archives/${posted.id}`).latest, false);
  assert.equal(env.db.read(`archives/${posted.id}`).generated, null);
  assert.equal(env.db.read(`archives/${posted.id}`).sha256, fx.sha256(Buffer.from("PK next")));
  assert.equal((await latestTermArchiveFile("ws1", "t1", "BIDA", "advisor_BIDA.xlsx", "r1")).id, "fbidanew");
  // the server's own filing (advisor-workbooks.ts passes the provenance): served, with the digest of what it stored
  const made = await createArchiveFile(erin, { ...common, filename: "Fall-2027-BIDA-advisor_BIDA-r1v1-made.xlsx", data: Buffer.from("PK made").toString("base64"), contentType: "text/html" }, { workspaceId: "ws1", termId: "t1", runId: "r1", runNumber: 1, versionId: "v1", versionNumber: 1, runStatus: "draft", practice: false, program: "BIDA", kind: "advisor_BIDA.xlsx", generator: "server-export-1" });
  const doc = env.db.read(`archives/${made.id}`);
  assert.equal(doc.contentType, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "an xlsx whatever was asked");
  assert.deepEqual(doc.generated, { workspaceId: "ws1", termId: "t1", runId: "r1", runNumber: 1, versionId: "v1", versionNumber: 1, runStatus: "draft", practice: false, program: "BIDA", kind: "advisor_BIDA.xlsx", generator: "server-export-1", sha256: fx.sha256(Buffer.from("PK made")) });
  assert.equal((await latestTermArchiveFile("ws1", "t1", "BIDA", "advisor_BIDA.xlsx", "r1")).id, made.id);
});

test("the advisor view names the version its workbook was made from (round 10, F5)", async () => {
  grownWorld();
  let view = await cost(R.term, "GET", { email: ANN, params: t1 });
  assert.deepEqual([view.res.json.files.BIDA.id, view.res.json.files.BIDA.versionId, view.res.json.files.BIDA.outOfDate], ["fbidanew", "v1", false]);
  const before = view.reads;
  seedGenerated("fbidav1b", "PK v1 again");
  view = await cost(R.term, "GET", { email: ANN, params: t1 });
  assert.deepEqual([view.res.json.files.BIDA.id, view.res.json.files.BIDA.versionId], ["fbidav1b", "v1"]);
  assert.ok(view.reads <= before + 1, `the version is on the doc already read: ${view.reads} reads vs ${before}`);
});

test("a draft run moved on to v2: the advisor's v1 copy is shown out of date until the v2 copy is filed (round 2 audit)", async () => {
  grownWorld();
  env.db.seed("terms/t1/runs/r1/versions/v2", { ...env.db.read("terms/t1/runs/r1/versions/v1"), number: 2, parentVersionId: "v1" });
  env.db.seed("terms/t1/runs/r1", { ...env.db.read("terms/t1/runs/r1"), headVersionId: "v2", versionCounter: 2 });
  let view = await call(R.term, "GET", { email: ANN, params: t1 });
  assert.deepEqual([view.json.files.BIDA.id, view.json.files.BIDA.versionId, view.json.files.BIDA.outOfDate, view.json.files.BIDA.final], ["fbidanew", "v1", true, false]);
  seedGenerated("fbidav2", "PK v2", { versionId: "v2", versionNumber: 2 });
  view = await call(R.term, "GET", { email: ANN, params: t1 });
  assert.deepEqual([view.json.files.BIDA.id, view.json.files.BIDA.versionId, view.json.files.BIDA.outOfDate], ["fbidav2", "v2", false]);
  const dl = await call(R.files, "GET", { email: ANN, params: { termId: "t1", program: "BIDA" } });
  assert.equal(dl.text, "PK v2");
});

// ---------- a pending request's "from" ----------
const ask = (email, body) => call(R.requests, "POST", { email, params: t1, body: { runId: "r1", versionId: "v1", ...body } });
const decide = (id, action) => call(R.staffRequests, "POST", { email: fx.ERIN, params: t1, body: { id, action } });
const staffList = async () => (await call(R.staffRequests, "GET", { email: fx.ERIN, params: t1 })).json.requests;

test("a pending request shows the student's section now (the head version's), on Erin's list and the advisor's", async () => {
  env = installTestFirestore();
  fx.seedWorld(env);
  for (const e of [ANN, BOB, fx.ERIN]) forgetNoAccess(e);
  // one more seat in 95-703 A, so another advisor's request can move the student there
  const ds = fx.dataset();
  ds.sections.find((x) => x.course === "95-703" && x.section === "A").capacity = 4;
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gzipSync(Buffer.from(JSON.stringify(ds))) });

  const mine = (await ask(ANN, { student: "x00000004", course: "95-703", to: "95-703 C", reason: "afternoon job" })).json.request;
  assert.equal(mine.from, "95-703 B");
  const other = (await ask(BOB, { student: "x00000004", course: "95-703", to: "95-703 A", reason: "mornings" })).json.request;
  assert.equal((await decide(other.id, "approve")).status, 200); // the student is now in 95-703 A

  const staff = await staffList();
  assert.equal(staff.find((r) => r.id === mine.id).from, "95-703 A");
  const { res, reads } = await cost(R.term, "GET", { email: ANN, params: t1 });
  assert.equal(res.json.requests.find((r) => r.id === mine.id).from, "95-703 A");
  // worked out from the head the advisor view already loaded: no second run / version / dataset read
  assert.ok(reads <= 8, `advisor term page cost ${reads} reads`);
  // at read time only: the stored request is untouched
  assert.equal(env.db.read(`terms/t1/change_requests/${mine.id}`).from, "95-703 B");

  // approving records the section the change really moved them from; decided requests are never recomputed
  const approved = await decide(mine.id, "approve");
  assert.equal(approved.status, 200, approved.text);
  assert.equal(approved.json.request.from, "95-703 A");
  assert.equal(env.db.read(`terms/t1/change_requests/${mine.id}`).from, "95-703 A");
  const after = await staffList();
  assert.equal(after.find((r) => r.id === mine.id).from, "95-703 A");
  assert.equal(after.find((r) => r.id === other.id).from, "95-703 B"); // its own record, though the student is in C now
});

test("a pending request's live 'from' is shown to the advisor only while the student is still in their programs", async () => {
  env = installTestFirestore();
  fx.seedWorld(env);
  for (const e of [ANN, fx.ERIN]) forgetNoAccess(e);
  const mine = (await ask(ANN, { student: "x00000004", course: "95-703", to: "95-703 C", reason: "afternoon job" })).json.request;
  assert.equal(mine.from, "95-703 B");
  // a later head (a new run on a new dataset: datasets and versions never change in place) moves the student AND
  // re-maps them to MAM
  const ds = fx.dataset();
  ds.students.find((x) => x.andrewId === "x00000004").program = "MAM";
  env.seed("terms/t1/datasets/ds2", { ...env.db.read("terms/t1/datasets/ds1"), blob: gzipSync(Buffer.from(JSON.stringify(ds))) });
  const moved = fx.assignments().map((a) => (a[0] === "x00000004" && a[1] === "95-703" ? ["x00000004", "95-703", "95-703 A", false] : a));
  env.seed("terms/t1/runs/r2", { ...env.db.read("terms/t1/runs/r1"), number: 2, datasetId: "ds2", headVersionId: "v2" });
  env.seed("terms/t1/runs/r2/versions/v2", { ...env.db.read("terms/t1/runs/r1/versions/v1"), assignments: gzipSync(Buffer.from(JSON.stringify(moved))) });
  env.seed("terms/t1", { ...env.db.read("terms/t1"), headRunId: "r2", runCounter: 2 });
  // staff see where the student is now; the BIDA advisor keeps what they saw when they asked
  assert.equal((await staffList()).find((r) => r.id === mine.id).from, "95-703 A");
  const own = (await call(R.term, "GET", { email: ANN, params: t1 })).json.requests.find((r) => r.id === mine.id);
  assert.equal(own.from, "95-703 B");
});

test("an advisor's page lists their newest 20 requests (ids sort newest first), every pending one, and stays cheap", async () => {
  env = installTestFirestore();
  fx.seedWorld(env);
  forgetNoAccess(ANN);
  const { changeRequestId } = await import("./advisor-store.ts");
  const base = (await ask(ANN, { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons" })).json.request;
  const doc = env.db.read(`terms/t1/change_requests/${base.id}`);
  const t0 = Date.now() - 40 * 86_400_000;
  for (let i = 0; i < 30; i++) {
    const at = t0 + i * 3_600_000;
    env.seed(`terms/t1/change_requests/${changeRequestId(at)}`, { ...doc, status: i === 29 ? "rejected" : "approved", createdAt: Timestamp.fromMillis(at), decisionNote: `#${i}` });
  }
  const { res, reads } = await cost(R.term, "GET", { email: ANN, params: t1 });
  assert.equal(res.status, 200, res.text);
  const listed = res.json.requests;
  assert.ok(listed.some((r) => r.id === base.id && r.status === "pending"), "the pending one");
  const notes = listed.filter((r) => r.decisionNote).map((r) => Number(r.decisionNote.slice(1)));
  assert.ok(notes.includes(29) && notes.includes(28), "the newest decisions (e.g. the latest rejection) are on the page");
  assert.ok(!notes.includes(0), "the oldest drop off first");
  assert.ok(reads <= 35, `page cost ${reads} reads with 31 requests`);
});

test("filing never sets the latest flag; the same hash dedupes only the same bytes (round 2 audit)", async () => {
  grownWorld();
  const { createArchiveFile } = await import("./archive.ts");
  const erin = { uid: "u-erin", email: fx.ERIN, role: "admin", advisor: null, advisorExpiredAt: null };
  const common = { year: 2027, source: "run", termId: "t1", runId: "r1", workspaceId: "ws1", versionId: "v1", versionNumber: 1 };
  const sched = await createArchiveFile(erin, { ...common, program: "All programs", filename: "schedule.xlsx", data: Buffer.from("PK s").toString("base64"), kind: "schedule.xlsx" });
  assert.equal(env.db.read(`archives/${sched.id}`).latest, false);
  const a = await createArchiveFile(erin, { ...common, program: "BIDA", filename: "a.xlsx", data: Buffer.from("PK a").toString("base64"), kind: "advisor_BIDA.xlsx", inputHash: "a".repeat(64) });
  assert.equal(env.db.read(`archives/${a.id}`).latest, false);
  // the same inputs and the same bytes: the copy on record
  const again = await createArchiveFile(erin, { ...common, program: "BIDA", filename: "a.xlsx", data: Buffer.from("PK a").toString("base64"), kind: "advisor_BIDA.xlsx", inputHash: "a".repeat(64) });
  assert.equal(again.unchanged, true);
  assert.equal(again.id, a.id);
  // the same hash with other bytes is its own copy: a hash the poster chose never answers for bytes it did not hold
  const other = await createArchiveFile(erin, { ...common, program: "BIDA", filename: "a2.xlsx", data: Buffer.from("PK a2").toString("base64"), kind: "advisor_BIDA.xlsx", inputHash: "a".repeat(64) });
  assert.ok(!other.unchanged);
  assert.notEqual(other.id, a.id);
  assert.equal(env.db.read(`archives/${other.id}`).sha256, fx.sha256(Buffer.from("PK a2")));
  // the same inputs in another term are that term's own copy, not a dedupe hit
  const t2 = await createArchiveFile(erin, { ...common, termId: "t2", program: "BIDA", filename: "a.xlsx", data: Buffer.from("PK a").toString("base64"), kind: "advisor_BIDA.xlsx", inputHash: "a".repeat(64) });
  assert.ok(!t2.unchanged);
});

test("a program whose workbook copies were all deleted costs a couple of reads per view, not a scan of every copy", async () => {
  grownWorld();
  const { latestTermArchiveFile } = await import("./archive.ts");
  for (const f of env.db.list("archives")) {
    if (f.kind === "advisor_BIDA.xlsx" && f.termId === "t1") env.db.seed(`archives/${f.id}`, { ...env.db.read(`archives/${f.id}`), deleted: true });
  }
  env.db.reads = 0;
  assert.equal(await latestTermArchiveFile("ws1", "t1", "BIDA", "advisor_BIDA.xlsx", "r1"), null);
  // the run read and one query that returns nothing (live copies only)
  assert.ok(env.db.reads <= 3, `${env.db.reads} reads`);
});
