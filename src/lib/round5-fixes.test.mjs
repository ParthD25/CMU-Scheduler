// node --test src/lib/round5-fixes.test.mjs — regressions for the round 5 review's findings (REPORT R5-47…), through the
// REAL route handlers on the in-memory Firestore: a revert, an approval or a live write never silently overwrites a
// later change; Ask and the edit route never tell whether something exists outside the caller's scope; Clear and the
// workbook download can't flood a log; what Ask remembers goes with the access in the removal's own commit; names in
// toasts and STALE messages stay inside the viewer's scope; the light refetch keeps a test run's status.
//   Extra sections for these tests: 95-703 D (MW 16:00, max 5) and 95-891 B (F 10:00, max 5).
import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { NOT_IN_DATA } = await import("./advisor-ask.ts");
const A = await import("./ask-auto.ts");
const { olderAnswer, unannounced, markChanged, isChangedNow, viewAfter, undoneActorOf, ownWrite } = await import("./live-text.ts");
const { REVERT_WALK } = await import("./edits.ts");
const { DOWNLOADS_PER_HOUR } = await import("./advisors.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  changes: await route("advisor/terms/[termId]/changes"),
  revert: await route("advisor/terms/[termId]/changes/revert"),
  requests: await route("advisor/terms/[termId]/requests"),
  term: await route("advisor/terms/[termId]"),
  ask: await route("advisor/terms/[termId]/ask"),
  file: await route("advisor/terms/[termId]/files/[program]"),
  staffChanges: await route("terms/[termId]/changes"),
  staffRevert: await route("terms/[termId]/changes/revert"),
  staffLive: await route("terms/[termId]/live"),
  staffRequests: await route("terms/[termId]/requests"),
  versions: await route("terms/[termId]/runs/[runId]/versions"),
  restoreRun: await route("terms/[termId]/runs/[runId]/restore"),
  advisors: await route("access/advisors"),
  access: await route("access"),
  prefs: await route("ask/prefs"),
};

const EDIE = "edie@school.edu"; // BIDA, Can edit, download on
const BEA = "bea@school.edu"; // BIDA, Can edit
const MO = "mo@school.edu"; // MAM, Can edit
const DUO = "duo@school.edu"; // BIDA + MAM, Can edit
const ANN = "ann@school.edu"; // BIDA, legacy row: Read only (fixture)
const t1 = { termId: "t1" };
const r1 = { termId: "t1", runId: "r1" };

let env;
const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed(`access/${EDIE}`, fx.advisorDoc(["BIDA"], { access: "edit", download: true, name: "Edie Advisor" }));
  env.seed(`access/${BEA}`, fx.advisorDoc(["BIDA"], { access: "edit", download: false, name: "Bea Advisor" }));
  env.seed(`access/${MO}`, fx.advisorDoc(["MAM"], { access: "edit", download: false, name: "Mo Advisor" }));
  env.seed(`access/${DUO}`, fx.advisorDoc(["BIDA", "MAM"], { access: "edit", download: false, name: "Duo Advisor" }));
  const ds = fx.dataset();
  ds.sections.push({ course: "95-703", section: "D", title: "Databases", units: 12, mini: "F", meetings: [{ days: "MW", start: 960, end: 1040 }], capacity: 5, enrolled: 0 });
  ds.sections.push({ course: "95-891", section: "B", title: "Python", units: 6, mini: "F", meetings: [{ days: "F", start: 600, end: 680 }], capacity: 5, enrolled: 0 });
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds) });
  for (const e of [EDIE, BEA, MO, DUO, ANN, fx.ERIN, fx.ED, fx.SUPER]) forgetNoAccess(e);
  return env;
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
const head = () => env.db.read("terms/t1/runs/r1").headVersionId;
const rowsOf = (versionId) => JSON.parse(gunzipSync(env.db.read(`terms/t1/runs/r1/versions/${versionId}`).assignments).toString());
const placed = (versionId, student, course) => rowsOf(versionId).find((a) => a[0] === student && a[1] === course)?.[2] ?? null;
const edit = (email, body) => call(R.changes, "POST", { email, params: t1, body: { reason: "moves to the afternoon", baseVersionId: head(), ...body } });
const revert = (email, versionId) => call(R.revert, "POST", { email, params: t1, body: { versionId } });
const staffEdit = (email, body) => call(R.staffChanges, "POST", { email, params: t1, body: { reason: "Erin's change", baseVersionId: head(), ...body } });
const log = (action) => env.db.list("access_log").filter((e) => e.action === action);
/** Runs `before` once, just before the next transaction whose code includes `marker` (a save that lands mid-request). */
function beforeNextTransaction(marker, before) {
  const original = env.db.runTransaction.bind(env.db);
  let armed = true;
  env.db.runTransaction = async (fn) => {
    if (armed && fn.toString().includes(marker)) {
      armed = false;
      await before();
    }
    return original(fn);
  };
}
const CREATE_VERSION_TX = "Nothing to undo.";

// ---------- a revert never silently overwrites a later change (finding 1) ----------
test("revert of an older change is refused once someone changed that course again, naming who; nothing is overwritten", async () => {
  fresh();
  const v2 = (await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" })).json.versionId;
  assert.equal((await staffEdit(fx.ERIN, { student: "x00000003", course: "95-703", to: "95-703 D" })).status, 201);
  const r = await revert(EDIE, v2);
  assert.equal(r.status, 409, r.text);
  assert.equal(r.json.error, "Can't revert this change now: x00000003's 95-703 was changed again after it (by Erin).");
  assert.equal(placed(head(), "x00000003", "95-703"), "95-703 D", "Erin's later change is kept");
  // an add from "needs attention" that someone moved afterwards: not unplaced over their change
  fresh();
  const add = (await edit(EDIE, { student: "x00000003", course: "95-891", to: "95-891 A" })).json.versionId;
  assert.equal((await staffEdit(fx.ERIN, { student: "x00000003", course: "95-891", to: "95-891 B" })).status, 201);
  assert.equal((await revert(EDIE, add)).status, 409);
  assert.equal(placed(head(), "x00000003", "95-891"), "95-891 B");
});

test("revert: the caller's own later change means revert the newest first; a later change to another course doesn't block", async () => {
  fresh();
  const v2 = (await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" })).json.versionId;
  const v3 = (await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 D" })).json.versionId;
  const older = await revert(EDIE, v2);
  assert.equal(older.status, 409);
  assert.equal(older.json.error, "Can't revert this change now: you changed x00000003's 95-703 again after it; revert the newer change first.");
  assert.equal((await revert(EDIE, v3)).status, 201, "the newest (the head) is an undo");
  assert.equal((await revert(EDIE, v2)).status, 201, "then the older one");
  assert.equal(placed(head(), "x00000003", "95-703"), "95-703 B");
  // another course of the same student changed after it: the revert still goes through and keeps that change
  fresh();
  const w2 = (await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 D" })).json.versionId;
  assert.equal((await staffEdit(fx.ERIN, { student: "x00000003", course: "95-891", to: "95-891 B" })).status, 201);
  assert.equal((await revert(EDIE, w2)).status, 201);
  assert.deepEqual([placed(head(), "x00000003", "95-703"), placed(head(), "x00000003", "95-891")], ["95-703 B", "95-891 B"]);
});

test("staff Ask Undo has the same guard: an Ask change someone changed again is refused, naming who", async () => {
  fresh();
  const applied = await staffEdit(fx.ED, { student: "x00000003", course: "95-703", to: "95-703 C" });
  assert.equal(applied.status, 201, applied.text);
  assert.equal((await staffEdit(fx.ERIN, { student: "x00000003", course: "95-703", to: "95-703 D" })).status, 201);
  const undo = await call(R.staffRevert, "POST", { email: fx.ED, params: t1, body: { versionId: applied.json.versionId } });
  assert.equal(undo.status, 409);
  assert.match(undo.json.error, /was changed again after it \(by Erin\)\.$/);
  assert.equal(placed(head(), "x00000003", "95-703"), "95-703 D");
});

// ---------- an approval never silently overwrites a later change (review sibling) ----------
test("approving a request after the student moved is refused when the card showed the old section; a fresh card approves", async () => {
  fresh();
  const asked = await call(R.requests, "POST", { email: ANN, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons", runId: "r1", versionId: head() } });
  assert.equal(asked.status, 201, asked.text);
  const id = asked.json.request.id;
  assert.equal((await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 D" })).status, 201);
  const stale = await call(R.staffRequests, "POST", { email: fx.ERIN, params: t1, body: { id, action: "approve", expectFrom: "95-703 B" } });
  assert.equal(stale.status, 409, stale.text);
  assert.equal(stale.json.error, "The schedule just changed (by Edie Advisor (BIDA)). Here's the latest; try again.");
  assert.equal(placed(head(), "x00000003", "95-703"), "95-703 D", "Edie's change is kept");
  const req = env.db.read(`terms/t1/change_requests/${id}`);
  assert.deepEqual([req.status, req.claim], ["pending", null], "still pending, claim released");
  // the card reloaded and shows D now: approving applies the request on top of it
  const ok = await call(R.staffRequests, "POST", { email: fx.ERIN, params: t1, body: { id, action: "approve", expectFrom: "95-703 D" } });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(placed(head(), "x00000003", "95-703"), "95-703 C");
  assert.equal((await call(R.staffRequests, "POST", { email: fx.ERIN, params: t1, body: { id: "x".repeat(29), action: "approve", expectFrom: 5 } })).status, 400);
});

// ---------- STALE names only who changed this student; another student's save mid-edit is retried (finding 7) ----------
test("STALE names whoever changed this student (a restore names Erin, never a later MAM editor)", async () => {
  fresh();
  const v2 = (await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" })).json.versionId;
  const restore = await call(R.versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "restore", fromVersionId: "v1", baseVersionId: v2, reason: "back" } });
  assert.equal(restore.status, 201, restore.text);
  assert.equal((await edit(MO, { student: "x00000102", course: "95-703", to: "95-703 C" })).status, 201);
  const stale = await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 D", baseVersionId: v2 });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.error, "The schedule just changed (by Erin). Here's the latest; try again.");
});

test("a save to another student between our read and our commit is retried on the new head, not refused", async () => {
  fresh();
  beforeNextTransaction(CREATE_VERSION_TX, async () => {
    assert.equal((await edit(MO, { student: "x00000102", course: "95-703", to: "95-703 C" })).status, 201);
  });
  const r = await edit(EDIE, { student: "x00000004", course: "95-891", to: "95-891 A" });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual([placed(head(), "x00000004", "95-891"), placed(head(), "x00000102", "95-703")], ["95-891 A", "95-703 C"], "both changes are in");
  // the same student changed in between: refused, naming who
  fresh();
  beforeNextTransaction(CREATE_VERSION_TX, async () => {
    assert.equal((await staffEdit(fx.ERIN, { student: "x00000004", course: "95-891", to: "95-891 B" })).status, 201);
  });
  const lost = await edit(EDIE, { student: "x00000004", course: "95-891", to: "95-891 A" });
  assert.equal(lost.status, 409);
  assert.equal(lost.json.error, "The schedule just changed (by Erin). Here's the latest; try again.");
  assert.equal(placed(head(), "x00000004", "95-891"), "95-891 B");
});

// ---------- names in toasts stay inside the viewer's programs (review sibling) ----------
test("a multi-program advisor's toast name shows only the programs the viewer shares; staff see all", async () => {
  fresh();
  const v1 = head();
  const e = await edit(DUO, { student: "x00000003", course: "95-703", to: "95-703 D" });
  assert.equal(e.status, 201, e.text);
  const q = `?live=1&run=r1&version=${head()}&since=${v1}`;
  const mine = await call(R.term, "GET", { email: EDIE, params: t1, path: `/api/advisor/terms/t1${q}` });
  assert.equal(mine.status, 200, mine.text);
  assert.equal(mine.json.lastChanges.entries[0].actor, "Duo Advisor (BIDA)");
  assert.ok(!JSON.stringify(mine.json.lastChanges).includes("MAM"), "the change entries never name MAM to a BIDA advisor");
  const staff = await call(R.staffLive, "GET", { email: fx.ERIN, params: t1, path: `/api/terms/t1/live?run=r1&version=${head()}&since=${v1}` });
  assert.equal(staff.json.lastChanges.entries[0].actor, "Duo Advisor (BIDA + MAM)");
});

// ---------- My changes after a re-add with fewer programs (finding 4) ----------
test("My changes and Ask changes drop a student the advisor no longer covers", async () => {
  fresh();
  const mam = await edit(DUO, { student: "x00000102", course: "95-703", to: "95-703 C", reason: "MAM only reason" });
  assert.equal(mam.status, 201, mam.text);
  const bida = await edit(DUO, { student: "x00000004", course: "95-891", to: "95-891 A", via: "ask" });
  assert.equal(bida.status, 201, bida.text);
  env.seed(`access/${DUO}`, fx.advisorDoc(["BIDA"], { access: "edit", download: false, name: "Duo Advisor" })); // re-added, BIDA only
  forgetNoAccess(DUO);
  const all = await call(R.changes, "GET", { email: DUO, params: t1 });
  assert.deepEqual(all.json.changes.map((c) => c.id), [bida.json.versionId]);
  assert.ok(!all.text.includes("x00000102") && !all.text.includes("MAM only reason"));
  const ask = await call(R.changes, "GET", { email: DUO, params: t1, path: "/api/x?via=ask" });
  assert.deepEqual(ask.json.changes.map((c) => c.id), [bida.json.versionId]);
  assert.equal((await revert(DUO, mam.json.versionId)).status, 403);
});

// ---------- no existence oracle (finding 2 and a review sibling) ----------
test("Auto never says whether a student exists in another program, by Andrew ID or by name", () => {
  const ds = fx.dataset();
  ds.students.find((s) => s.andrewId === "x00000101").name = "Zed Quill"; // a MAM student with no program word in the name
  const bida = ds.students.filter((s) => s.program === "BIDA");
  const run = (q) => A.proposalsFor(A.parseChangeCommand(q), ds, fx.assignments(), fx.unplaced(), bida, "v1");
  for (const q of ["move x00000101 95-703 to B", "move X00000101 95-703 to B", "move x09999999 95-703 to B", "move Zed Quill 95-703 to B", "move Zed Quilt 95-703 to B", "fix the time conflict for Zed Quill"]) {
    assert.deepEqual(run(q), { proposals: [], answer: NOT_IN_DATA }, q);
  }
  assert.equal(run("move x00000003 95-703 to C").proposals.length, 1, "an own student still gets a proposal");
});

test("a section of another program's course reads exactly like a section that doesn't exist (edit route and Auto)", async () => {
  fresh();
  const other = await edit(EDIE, { student: "x00000003", course: "95-703", to: "93-801 A" }); // MAM's course
  const nowhere = await edit(EDIE, { student: "x00000003", course: "95-703", to: "93-801 Z" });
  assert.deepEqual([other.status, nowhere.status], [409, 409]);
  assert.equal(other.json.error, "93-801 A is not a section of 95-703 or of an alternative the engine allows.");
  assert.equal(nowhere.json.error.replace("93-801 Z", "93-801 A"), other.json.error);
  const ask = (question) => call(R.ask, "POST", { email: EDIE, params: t1, body: { question, auto: true } });
  const [a, b] = [await ask("move x00000003 95-703 to 93-801 A"), await ask("move x00000003 95-703 to 93-801 Z")];
  assert.equal(a.json.answer, `${NOT_IN_DATA} 93-801 A is not a section of 95-703 or of an alternative the engine allows.`);
  assert.equal(b.json.answer.replace("93-801 Z", "93-801 A"), a.json.answer);
});

// ---------- Clear and downloads can't flood a log (finding 3 and a review sibling) ----------
test("Clear writes nothing when there is nothing to clear, so it can't flood the access log", async () => {
  fresh();
  for (let i = 0; i < 5; i++) assert.equal((await call(R.prefs, "DELETE", { email: EDIE })).status, 200);
  assert.equal(log("ask_prefs_cleared").length, 0);
  assert.equal(env.db.read(`ask_prefs/${EDIE}`), undefined);
  env.seed(`ask_prefs/${EDIE}`, { uid: env.uidOf(EDIE), defaultTermId: "t1", intents: { summary: 2 } });
  for (let i = 0; i < 3; i++) assert.equal((await call(R.prefs, "DELETE", { email: EDIE })).status, 200);
  assert.equal(log("ask_prefs_cleared").length, 1, "one entry for the one real clear");
  assert.equal(log("ask_prefs_cleared")[0].workspaceId, "ws1");
  assert.equal(env.db.read(`ask_prefs/${EDIE}`), undefined);
});

test("workbook downloads are limited per hour; a refused try writes no audit entry and no quota hit", async () => {
  fresh();
  const now = Date.now();
  env.seed(`advisor_download_rate/${EDIE}`, { hits: Array.from({ length: DOWNLOADS_PER_HOUR - 1 }, (_, i) => now - 60_000 - i), updatedAt: now });
  const views = () => env.db.list("terms/t1/audit_advisor").filter((e) => e.action === "advisor_view" && e.meta?.file).length;
  const ok = await call(R.file, "GET", { email: EDIE, params: { termId: "t1", program: "BIDA" } });
  assert.equal(ok.status, 200, ok.text.slice(0, 200));
  assert.equal(views(), 1);
  const hits = env.db.read(`advisor_download_rate/${EDIE}`).hits.length;
  assert.equal(hits, DOWNLOADS_PER_HOUR);
  const refused = await call(R.file, "GET", { email: EDIE, params: { termId: "t1", program: "BIDA" } });
  assert.equal(refused.status, 429);
  // round 9 (QA A12): when to try again as a clock time and minutes, not seconds
  assert.match(refused.json.error, /^Workbook downloads are limited to 30 an hour\. Try again at (\w{3} \d{1,2}, )?\d{1,2}:\d{2} [AP]M \(in [^)]+\)\.$/);
  assert.equal(views(), 1, "no audit entry for a refused try");
  assert.equal(env.db.read(`advisor_download_rate/${EDIE}`).hits.length, hits, "a refused hit writes nothing");
});

// ---------- what Ask remembers goes with the access (finding 6) ----------
test("a removal deletes what Ask remembered in its own commit; a question answered across the removal doesn't bring it back", async () => {
  fresh();
  env.seed(`ask_prefs/${EDIE}`, { defaultTermId: "t1", intents: { summary: 1 } });
  assert.equal((await call(R.advisors, "POST", { email: fx.ERIN, body: { action: "remove", email: EDIE } })).status, 200);
  assert.equal(env.db.read(`ask_prefs/${EDIE}`), undefined);
  // Bea asks; Erin's removal commits while the answer is being written: no prefs come back, the question is audited
  beforeNextTransaction('"advisor_asked"', async () => {
    assert.equal((await call(R.advisors, "POST", { email: fx.ERIN, body: { action: "remove", email: BEA } })).status, 200);
  });
  const asked = await call(R.ask, "POST", { email: BEA, params: t1, body: { question: "full sections" } });
  assert.equal(asked.status, 200, asked.text);
  assert.equal(env.db.read(`ask_prefs/${BEA}`), undefined);
  assert.equal(env.db.list("terms/t1/audit_advisor").filter((e) => e.action === "advisor_asked" && e.actor === BEA).length, 1);
  // 2026-10-31: Ask remembers nothing, so an active advisor's question writes no prefs either (it is still audited)
  const kept = await call(R.ask, "POST", { email: MO, params: t1, body: { question: "full sections" } });
  assert.equal(kept.status, 200);
  assert.equal(env.db.read(`ask_prefs/${MO}`), undefined);
  assert.equal(env.db.list("terms/t1/audit_advisor").filter((e) => e.action === "advisor_asked" && e.actor === MO).length, 1);
});

test("a staff removal deletes what Ask remembered in the same commit as the row", async () => {
  fresh();
  env.seed(`ask_prefs/${fx.ED}`, { defaultTermId: "t1", intents: { summary: 1 } });
  assert.equal((await call(R.access, "POST", { email: fx.SUPER, body: { action: "remove", email: fx.ED } })).status, 200);
  assert.deepEqual([env.db.read(`access/${fx.ED}`), env.db.read(`ask_prefs/${fx.ED}`)], [undefined, undefined]);
});

// ---------- the light refetch (finding 5) ----------
test("the light refetch keeps a test run's status and number from the cached run facts, still at 2 reads", async () => {
  fresh();
  env.seed("terms/t1/runs/r1", { ...env.db.read("terms/t1/runs/r1"), status: "test" });
  const full = await call(R.term, "GET", { email: EDIE, params: t1 });
  assert.equal(full.json.run.status, "test");
  const v1 = head();
  assert.equal((await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 D" })).status, 201);
  const path = `/api/advisor/terms/t1?live=1&run=r1&version=${head()}&since=${v1}`;
  await call(R.term, "GET", { email: EDIE, params: t1, path }); // warms the version cache
  const before = env.db.reads;
  const live = await call(R.term, "GET", { email: EDIE, params: t1, path });
  assert.equal(live.status, 200, live.text);
  assert.deepEqual([live.json.run.status, live.json.run.number, live.json.run.headVersionId], ["test", 1, head()]);
  assert.ok(env.db.reads - before <= 2, `the refetch read ${env.db.reads - before}`);
});

test("an older refetch answer that lands last is recognised and dropped", () => {
  const shown = { id: "r1", versionNumber: 5 };
  assert.equal(olderAnswer(shown, { id: "r1", versionNumber: 4 }), true);
  assert.equal(olderAnswer(shown, { id: "r1", versionNumber: 5 }), false);
  assert.equal(olderAnswer(shown, { id: "r1", versionNumber: 6 }), false);
  assert.equal(olderAnswer(shown, { id: "r2", versionNumber: 1 }), false, "another run is never 'older'");
  assert.equal(olderAnswer(null, { id: "r1", versionNumber: 1 }), false);
});

// ---------- second review: a change checked on the head never lands in a run that stopped being the head ----------
const STALE_BY_ERIN = "The schedule just changed (by Erin). Here's the latest; try again.";
/** Erin restores r1 as a new head run (same rows, a new run). */
const restoreRunByErin = async () => {
  const r = await call(R.restoreRun, "POST", { email: fx.ERIN, params: r1, body: { baseRunId: "r1", reason: "start again" } });
  assert.equal(r.status, 201, r.text);
  return r.json.run.id;
};
const runOf = (id) => env.db.read(`terms/t1/runs/${id}`);

test("an edit, a revert and an approval racing a run restore are refused naming Erin, and nothing is saved to either run", async () => {
  // the edit: checked on r1, the restore commits first; the rows are the same, so only the run tells
  fresh();
  const before = runOf("r1").versionCounter;
  let r2 = null;
  beforeNextTransaction(CREATE_VERSION_TX, async () => (r2 = await restoreRunByErin()));
  const lost = await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" });
  assert.equal(lost.status, 409, lost.text);
  assert.equal(lost.json.error, STALE_BY_ERIN);
  assert.equal(runOf("r1").versionCounter, before, "nothing saved to the old run");
  assert.equal(runOf(r2).versionCounter, 1, "nothing saved to the new head run");
  assert.equal(env.db.read("terms/t1").headRunId, r2);
  // the revert of the caller's own older change
  fresh();
  const v2 = (await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" })).json.versionId;
  assert.equal((await edit(EDIE, { student: "x00000004", course: "95-891", to: "95-891 A" })).status, 201);
  const counted = runOf("r1").versionCounter;
  beforeNextTransaction(CREATE_VERSION_TX, async () => (r2 = await restoreRunByErin()));
  const rev = await revert(EDIE, v2);
  assert.equal(rev.status, 409, rev.text);
  assert.equal(rev.json.error, STALE_BY_ERIN);
  assert.deepEqual([runOf("r1").versionCounter, runOf(r2).versionCounter], [counted, 1]);
  // the approval: still pending, nothing applied
  fresh();
  const asked = await call(R.requests, "POST", { email: ANN, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons", runId: "r1", versionId: head() } });
  assert.equal(asked.status, 201, asked.text);
  beforeNextTransaction(CREATE_VERSION_TX, async () => (r2 = await restoreRunByErin()));
  const appr = await call(R.staffRequests, "POST", { email: fx.ERIN, params: t1, body: { id: asked.json.request.id, action: "approve", expectFrom: "95-703 B" } });
  assert.equal(appr.status, 409, appr.text);
  assert.equal(appr.json.error, STALE_BY_ERIN);
  assert.equal(env.db.read(`terms/t1/change_requests/${asked.json.request.id}`).status, "pending");
  assert.equal(runOf(r2).versionCounter, 1);
});

test("an edit after a run restore, on the new head, goes through (only the race is refused)", async () => {
  fresh();
  const r2 = await restoreRunByErin();
  const base = runOf(r2).headVersionId;
  const r = await call(R.changes, "POST", { email: EDIE, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: "moves to the afternoon", baseVersionId: base } });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.runId, r2);
  assert.equal(runOf("r1").versionCounter, 1, "the old run is untouched");
});

// ---------- second review: an approval is retried like an edit when another student's save lands mid-approval ----------
test("approving while a MAM advisor saves another student goes through on the new head, keeping both changes", async () => {
  fresh();
  const asked = await call(R.requests, "POST", { email: ANN, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons", runId: "r1", versionId: head() } });
  assert.equal(asked.status, 201, asked.text);
  beforeNextTransaction(CREATE_VERSION_TX, async () => {
    assert.equal((await edit(MO, { student: "x00000102", course: "95-703", to: "95-703 D" })).status, 201);
  });
  const ok = await call(R.staffRequests, "POST", { email: fx.ERIN, params: t1, body: { id: asked.json.request.id, action: "approve", expectFrom: "95-703 B" } });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual([placed(head(), "x00000003", "95-703"), placed(head(), "x00000102", "95-703")], ["95-703 C", "95-703 D"]);
  assert.equal(env.db.read(`terms/t1/change_requests/${asked.json.request.id}`).status, "approved");
});

// ---------- second review: a second revert of the same change says it's already back ----------
test("reverting a change that is already back says so instead of blaming a later change", async () => {
  fresh();
  const v2 = (await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" })).json.versionId;
  assert.equal((await edit(EDIE, { student: "x00000004", course: "95-891", to: "95-891 A" })).status, 201);
  assert.equal((await revert(EDIE, v2)).status, 201);
  const again = await revert(EDIE, v2);
  assert.equal(again.status, 409, again.text);
  assert.equal(again.json.error, "Can't revert this change now: x00000003's 95-703 is already back where it was before this change.");
  assert.equal(placed(head(), "x00000003", "95-703"), "95-703 B");
  // the caller's own revert in between is not "a newer change to revert first": it is already back
  fresh();
  const w2 = (await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" })).json.versionId;
  assert.equal((await revert(EDIE, w2)).status, 201, "the head: an undo");
  const twice = await revert(EDIE, w2);
  assert.equal(twice.status, 409, twice.text);
  assert.match(twice.json.error, /is already back where it was before this change\.$/);
});

// ---------- second review: a permissions-only update keeps the role stored at commit time ----------
test("a download toggle retried after an aborted commit keeps a demotion that landed in between", async () => {
  fresh();
  env.db._abortOnce = async () => {
    // another super admin demotes Ed to Viewer between the first attempt and the retry
    env.seed(`access/${fx.ED}`, { ...env.db.read(`access/${fx.ED}`), role: "viewer" });
  };
  const r = await call(R.access, "POST", { email: fx.SUPER, body: { action: "update", email: fx.ED, download: false } });
  assert.equal(r.status, 200, r.text);
  const row = env.db.read(`access/${fx.ED}`);
  assert.deepEqual([row.role, row.download], ["viewer", false], "the demotion stays; only download changed");
  const entry = log("update").at(-1);
  assert.deepEqual([entry.role, entry.previousRole], ["viewer", "viewer"]);
});

// ---------- second review: live updates told once, and a switch glows in both courses ----------
test("each change is announced once per tab, even when two refetch answers carry it", () => {
  const e = (student, at) => ({ actor: "Erin", at, student, course: "95-703", from: "95-703 B", to: "95-703 C" });
  const now = Date.parse("2026-10-22T12:00:00Z");
  const first = unannounced([e("x00000003", "2026-10-22T11:59:58Z")], now);
  assert.equal(first.length, 1);
  const second = unannounced([e("x00000003", "2026-10-22T11:59:58Z"), e("x00000004", "2026-10-22T11:59:59Z")], now + 1_000);
  assert.deepEqual(second.map((x) => x.student), ["x00000004"], "the one already told is left out");
  assert.equal(unannounced([e("x00000003", "2026-10-22T11:59:58Z")], now + 11 * 60_000).length, 1, "forgotten after ten minutes");
});

test("a switch to another course highlights both the course it replaced and the new one", () => {
  markChanged([{ student: "x00000003", course: "95-891", toCourse: "95-892" }]);
  assert.equal(isChangedNow("x00000003", "95-891"), true);
  assert.equal(isChangedNow("x00000003", "95-892"), true);
  assert.equal(isChangedNow("x00000003", "95-703"), false);
  markChanged([{ student: "x00000004", course: "95-703", toCourse: null }]);
  assert.equal(isChangedNow("x00000004"), true);
});

// ---------- third review: a revert is refused over any later change still in effect, even back to the same section ----------
test("a later change that put the student back in the same section still blocks a revert (A→B→A), naming who", async () => {
  fresh();
  const v1 = (await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 D" })).json.versionId;
  assert.equal((await staffEdit(fx.ERIN, { student: "x00000003", course: "95-703", to: "95-703 B" })).status, 201);
  assert.equal((await edit(BEA, { student: "x00000003", course: "95-703", to: "95-703 D" })).status, 201);
  const r = await revert(EDIE, v1);
  assert.equal(r.status, 409, r.text);
  assert.equal(r.json.error, "Can't revert this change now: x00000003's 95-703 was changed again after it (by Bea Advisor (BIDA)).");
  assert.equal(placed(head(), "x00000003", "95-703"), "95-703 D", "Bea's change is kept");
  // Erin's History restore of that very version is her own later decision: kept too
  fresh();
  const w1 = (await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 D" })).json.versionId;
  assert.equal((await edit(MO, { student: "x00000102", course: "95-703", to: "95-703 C" })).status, 201);
  assert.equal((await staffEdit(fx.ERIN, { student: "x00000003", course: "95-703", to: "95-703 B" })).status, 201);
  const restore = await call(R.versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "restore", fromVersionId: w1, baseVersionId: head(), reason: "back to D" } });
  assert.equal(restore.status, 201, restore.text);
  const blocked = await revert(EDIE, w1);
  assert.equal(blocked.status, 409, blocked.text);
  assert.match(blocked.json.error, /was changed again after it \(by Erin\)\.$/);
  assert.equal(placed(head(), "x00000003", "95-703"), "95-703 D");
});

test("a change that was taken back (undone, or reverted) doesn't block reverting the one before it", async () => {
  // newest first, when the newer one is no longer the head: its revert is an edit that names what it reverted
  fresh();
  const v2 = (await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" })).json.versionId;
  const v3 = (await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 D" })).json.versionId;
  assert.equal((await edit(MO, { student: "x00000102", course: "95-703", to: "95-703 D" })).status, 201); // C stays free for the way back
  const back3 = await revert(EDIE, v3);
  assert.equal(back3.status, 201, back3.text);
  assert.equal(env.db.read(`terms/t1/runs/r1/versions/${back3.json.versionId}`).revertOf, v3, "the revert names what it reverted");
  const back2 = await revert(EDIE, v2);
  assert.equal(back2.status, 201, back2.text);
  assert.equal(placed(head(), "x00000003", "95-703"), "95-703 B");
  // Erin's own Ask change and her Undo of it (not the head by then) cancel out: Edie's older change is still revertible
  fresh();
  const e1 = (await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" })).json.versionId;
  const erin = await staffEdit(fx.ERIN, { student: "x00000003", course: "95-703", to: "95-703 D" });
  assert.equal(erin.status, 201, erin.text);
  assert.equal((await edit(MO, { student: "x00000102", course: "95-703", to: "95-703 D" })).status, 201); // C stays free for the way back
  assert.equal((await call(R.staffRevert, "POST", { email: fx.ERIN, params: t1, body: { versionId: erin.json.versionId } })).status, 201);
  assert.equal((await revert(EDIE, e1)).status, 201);
  assert.equal(placed(head(), "x00000003", "95-703"), "95-703 B");
  // the caller's own undo of a newer change jumps back to what it copied: the change before that is "yours, revert it first"
  fresh();
  const u2 = (await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" })).json.versionId;
  assert.equal((await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 D" })).status, 201);
  const u4 = (await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 B" })).json.versionId;
  assert.equal((await revert(EDIE, u4)).status, 201, "the head: an undo back to D");
  const own = await revert(EDIE, u2);
  assert.equal(own.status, 409, own.text);
  assert.equal(own.json.error, "Can't revert this change now: you changed x00000003's 95-703 again after it; revert the newer change first.");
});

// ---------- third review: live entries name their version, so a tab drops only its own write ----------
test("live entries carry their version: someone else's change to the same cell survives the own-write filter", async () => {
  fresh();
  const shownId = head(); // what the advisor's screen shows
  assert.equal((await staffEdit(fx.ERIN, { student: "x00000003", course: "95-703", to: "95-703 D" })).status, 201);
  // the advisor's Ask proposal was made on the server head (Erin's), so the save goes through on top of it
  const mine = await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" });
  assert.equal(mine.status, 201, mine.text);
  const path = `/api/advisor/terms/t1?live=1&run=r1&version=${mine.json.versionId}&since=${shownId}`;
  const live = await call(R.term, "GET", { email: EDIE, params: t1, path });
  assert.equal(live.status, 200, live.text);
  const others = live.json.lastChanges.entries.filter((e) => e.versionId !== mine.json.versionId);
  assert.deepEqual(others.map((e) => [e.actor, e.student, e.course, e.from, e.to]), [["Erin", "x00000003", "95-703", "95-703 B", "95-703 D"]]);
  // the staff Ask apply says which version it was saved on top of: someone else's that landed first
  fresh();
  const screen = head();
  let edie = null;
  beforeNextTransaction(CREATE_VERSION_TX, async () => {
    edie = await edit(EDIE, { student: "x00000004", course: "95-891", to: "95-891 A" });
    assert.equal(edie.status, 201);
  });
  const applied = await staffEdit(fx.ERIN, { student: "x00000003", course: "95-703", to: "95-703 D", baseVersionId: screen });
  assert.equal(applied.status, 201, applied.text);
  assert.equal(applied.json.parentVersionId, edie.json.versionId);
  const told = await call(R.staffLive, "GET", { email: fx.ERIN, params: t1, path: `/api/terms/t1/live?run=r1&version=${applied.json.versionId}&since=${screen}` });
  assert.deepEqual(
    told.json.lastChanges.entries.filter((e) => e.versionId !== applied.json.versionId).map((e) => [e.student, e.course, e.to]),
    [["x00000004", "95-891", "95-891 A"]],
  );
});

// ---------- third review: the page helpers that keep the screen honest ----------
test("a whole-view answer older than the screen keeps the screen's schedule and takes only requests and files", () => {
  const shown = { run: { id: "r1", versionNumber: 5 }, view: "v5", requests: ["old"], files: { A: 1 } };
  const older = { run: { id: "r1", versionNumber: 4 }, view: "v4", requests: ["new"], files: { A: 2 } };
  assert.deepEqual(viewAfter(shown, older, ["requests", "files"]), { run: { id: "r1", versionNumber: 5 }, view: "v5", requests: ["new"], files: { A: 2 } });
  const newer = { ...older, run: { id: "r1", versionNumber: 6 } };
  assert.equal(viewAfter(shown, newer, ["requests"]), newer);
  assert.equal(viewAfter(null, older, ["requests"]), older);
  assert.equal(viewAfter(shown, older, []).run.versionNumber, 5, "the dialog's base comes from the newer screen");
});

test("Review's Undo names whose change it takes back, through undo chains, and names nobody until the list reaches it", () => {
  const E1 = { id: "E1", actor: "edie@school.edu", kind: "edit", fromVersionId: null };
  const U = { id: "U", actor: "erin@school.edu", kind: "undo", fromVersionId: "E1" };
  const UU = { id: "UU", actor: "ed@school.edu", kind: "undo", fromVersionId: "U" };
  assert.equal(undoneActorOf(U, [E1, U]), "edie@school.edu");
  assert.equal(undoneActorOf(UU, [E1, U, UU]), "edie@school.edu");
  assert.equal(undoneActorOf(U, []), null, "the list hasn't loaded: no name (the undo's author may not have made that change)");
  assert.equal(undoneActorOf(UU, [U, UU]), null, "a chain the list doesn't reach yet");
  assert.equal(undoneActorOf(E1, []), "edie@school.edu");
  assert.equal(undoneActorOf(null, [E1]), null);
});

// ---------- fourth review: a revert too far back to check is refused, never guessed ----------
test("a revert further back than the walk can check is refused, even when the section looks unchanged", async () => {
  fresh();
  const v1 = (await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 D" })).json.versionId;
  assert.equal((await staffEdit(fx.ERIN, { student: "x00000003", course: "95-703", to: "95-703 B" })).status, 201);
  assert.equal((await edit(BEA, { student: "x00000003", course: "95-703", to: "95-703 D" })).status, 201);
  for (let i = 0; i <= REVERT_WALK; i++) { // Bea's change ends up just past the walk's reach
    const r = await edit(MO, { student: "x00000102", course: "95-703", to: i % 2 ? "95-703 C" : "95-703 D" });
    assert.equal(r.status, 201, r.text);
  }
  const r = await revert(EDIE, v1);
  assert.equal(r.status, 409, r.text);
  assert.equal(r.json.error, "Can't revert this change now: it is too far back to check what changed since. Set the section by hand instead.");
  assert.equal(placed(head(), "x00000003", "95-703"), "95-703 D", "Bea's change is kept");
});

test("this tab's own writes are never announced as someone else's change", () => {
  const now = Date.parse("2026-10-22T12:00:00Z");
  ownWrite("Vown", now);
  const e = (versionId, student) => ({ actor: "Erin", at: "2026-10-22T11:59:59Z", student, course: "95-703", from: "95-703 B", to: "95-703 D", versionId });
  assert.deepEqual(unannounced([e("Vown", "x00000003"), e("Vother", "x00000004")], now).map((x) => x.versionId), ["Vother"]);
});

// ---------- fifth review: the walk's reach, and what the approval check compares ----------
test("a change exactly REVERT_WALK versions back can still be reverted", async () => {
  fresh();
  const v1 = (await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 D" })).json.versionId;
  for (let i = 0; i < REVERT_WALK; i++) {
    const r = await edit(MO, { student: "x00000102", course: "95-703", to: i % 2 ? "95-703 C" : "95-703 D" });
    assert.equal(r.status, 201, r.text);
  }
  const run = env.db.read("terms/t1/runs/r1");
  assert.equal(run.versionCounter - env.db.read(`terms/t1/runs/r1/versions/${v1}`).number, REVERT_WALK);
  const r = await revert(EDIE, v1);
  assert.equal(r.status, 201, r.text);
  assert.equal(placed(head(), "x00000003", "95-703"), "95-703 B");
});

test("an approval compares only the section: a student moved away and back since the card loaded approves as shown", async () => {
  fresh();
  const asked = await call(R.requests, "POST", { email: ANN, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons", runId: "r1", versionId: head() } });
  assert.equal(asked.status, 201, asked.text);
  assert.equal((await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 D" })).status, 201);
  assert.equal((await edit(BEA, { student: "x00000003", course: "95-703", to: "95-703 B" })).status, 201);
  const ok = await call(R.staffRequests, "POST", { email: fx.ERIN, params: t1, body: { id: asked.json.request.id, action: "approve", expectFrom: "95-703 B" } });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(placed(head(), "x00000003", "95-703"), "95-703 C");
});

// ---------- sixth review: a change counted only by number is never the caller's own ----------
test("the light refetch never counts the caller's own restore (or other row-less version) as a change by others", async () => {
  fresh();
  const before = head();
  const v2 = (await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" })).json.versionId;
  const restore = await call(R.versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "restore", fromVersionId: before, baseVersionId: v2, reason: "back" } });
  assert.equal(restore.status, 201, restore.text);
  const path = `/api/terms/t1/live?run=r1&version=${head()}&since=${v2}`;
  const mine = await call(R.staffLive, "GET", { email: fx.ERIN, params: t1, path });
  assert.deepEqual([mine.json.lastChanges.entries.length, mine.json.lastChanges.others], [0, 0], "Erin's own restore");
  const theirs = await call(R.staffLive, "GET", { email: fx.ED, params: t1, path });
  assert.deepEqual([theirs.json.lastChanges.entries.length, theirs.json.lastChanges.others], [0, 1], "the same restore, told to Ed");
});

test("an advisor's light refetch never counts their own versions past the five entries as changes by others", async () => {
  fresh();
  const since = head();
  for (const [student, to] of [["x00000003", "95-703 C"], ["x00000004", "95-891 A"], ["x00000003", "95-703 D"], ["x00000004", "95-891 B"], ["x00000003", "95-703 C"], ["x00000004", "95-891 A"]]) {
    const r = await edit(EDIE, { student, course: to.slice(0, 6), to });
    assert.equal(r.status, 201, r.text);
  }
  const path = `/api/advisor/terms/t1?live=1&run=r1&version=${head()}&since=${since}`;
  const mine = await call(R.term, "GET", { email: EDIE, params: t1, path });
  assert.deepEqual([mine.json.lastChanges.entries.length, mine.json.lastChanges.others], [5, 0], "Edie's own sixth edit");
  const theirs = await call(R.term, "GET", { email: BEA, params: t1, path });
  assert.deepEqual([theirs.json.lastChanges.entries.length, theirs.json.lastChanges.others], [5, 1], "the same edits, told to Bea");
});
