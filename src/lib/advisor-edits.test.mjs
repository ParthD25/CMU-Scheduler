// node --test src/lib/advisor-edits.test.mjs — round 5 §3: "Can edit" advisors change their students' sections
// directly. REAL route handlers on the in-memory Firestore: every edit is checked on the current head (seats, max,
// conflicts, plan), saved as its own version (audited advisor_edit, the live counter in the same write), revertible in
// one click by the advisor who made it; read-only advisors keep Request a change; advisors never reach History or a log.
//   Seats (advisor-fixture.mjs): 95-703 A full (3/3), 95-703 B 3/3, 95-703 C 0/1 (TR 9:00, clashes with 95-891 A),
//   95-891 A 2/10; x00000003 and x00000004 still need 95-891.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { ADVISOR_READ_ONLY } = await import("./permissions.ts");
const { EDITS_PER_HOUR } = await import("./advisors.ts");
const { gunzipSync } = await import("node:zlib");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  changes: await route("advisor/terms/[termId]/changes"),
  revert: await route("advisor/terms/[termId]/changes/revert"),
  requests: await route("advisor/terms/[termId]/requests"),
  term: await route("advisor/terms/[termId]"),
  advisors: await route("access/advisors"),
  staffRequests: await route("terms/[termId]/requests"),
  versions: await route("terms/[termId]/runs/[runId]/versions"),
  version: await route("terms/[termId]/runs/[runId]/versions/[versionId]"),
  audit: await route("terms/[termId]/audit"),
  access: await route("access"),
};

const EDIE = "edie@school.edu"; // BIDA, Can edit
const BEA = "bea@school.edu"; // BIDA, Can edit
const ANN = "ann@school.edu"; // BIDA, legacy row: Read only
const RHEA = "rhea@school.edu"; // BIDA, Read only
const t1 = { termId: "t1" };

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed(`access/${EDIE}`, fx.advisorDoc(["BIDA"], { access: "edit", download: true, name: "Edie Advisor" }));
  env.seed(`access/${BEA}`, fx.advisorDoc(["BIDA"], { access: "edit", download: false }));
  env.seed(`access/${RHEA}`, fx.advisorDoc(["BIDA"], { access: "read", download: false }));
  for (const e of [EDIE, BEA, ANN, RHEA, fx.ERIN, fx.ED]) forgetNoAccess(e);
  return env;
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
const head = () => env.db.read("terms/t1/runs/r1").headVersionId;
const edit = (email, body) => call(R.changes, "POST", { email, params: t1, body: { reason: "moves to the afternoon", baseVersionId: head(), ...body } });
const revert = (email, versionId) => call(R.revert, "POST", { email, params: t1, body: { versionId } });
const rowsOf = (versionId) => JSON.parse(gunzipSync(env.db.read(`terms/t1/runs/r1/versions/${versionId}`).assignments).toString());
const placed = (versionId, student, course) => rowsOf(versionId).find((a) => a[0] === student && a[1] === course)?.[2] ?? null;
const audit = (action) => env.db.list("terms/t1/audit").filter((e) => e.action === action);

test("a Can-edit advisor's edit applies at once: its own version, locked, audited advisor_edit, the live counter moved", async () => {
  fresh();
  const r = await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(r.json.change, { student: "x00000003", course: "95-703", from: "95-703 B", to: "95-703 C", toCourse: "95-703" });
  assert.deepEqual(r.json.seats, { before: 0, after: 1, capacity: 1 });
  const v = env.db.read(`terms/t1/runs/r1/versions/${r.json.versionId}`);
  assert.deepEqual([v.kind, v.actor, v.via, v.number], ["move", EDIE, "advisor", 2]);
  assert.match(v.reason, /^Advisor edit \(edie@school\.edu\): moves to the afternoon/);
  assert.deepEqual(rowsOf(r.json.versionId).find((a) => a[0] === "x00000003" && a[1] === "95-703"), ["x00000003", "95-703", "95-703 C", true]);
  assert.equal(head(), r.json.versionId);
  const [a] = audit("advisor_edit");
  assert.deepEqual([a.actor, a.student, a.course, a.from, a.to, a.meta.kind, a.meta.program], [EDIE, "x00000003", "95-703", "95-703 B", "95-703 C", "move", "BIDA"]);
  const live = env.db.read("term_live/t1");
  assert.deepEqual([live.seq, live.headRunId, live.headVersionId, live.programs], [1, "r1", r.json.versionId, { BIDA: 1 }]);
  assert.ok(!JSON.stringify(live).includes("x0000"), "the counter holds no student id");
  // an alternative-free add from "needs attention": x00000004 into 95-891 A
  const add = await edit(EDIE, { student: "x00000004", course: "95-891", to: "95-891 A" });
  assert.equal(add.status, 201, add.text);
  assert.equal(env.db.read(`terms/t1/runs/r1/versions/${add.json.versionId}`).kind, "add");
});

test("read only (a legacy row or Read only): 403 with 'Use Request a change'; Request a change still works for them", async () => {
  fresh();
  for (const email of [ANN, RHEA]) {
    const r = await edit(email, { student: "x00000003", course: "95-703", to: "95-703 C" });
    assert.equal(r.status, 403);
    assert.equal(r.json.error, ADVISOR_READ_ONLY);
    const rv = await revert(email, "v1");
    assert.equal(rv.status, 403);
  }
  assert.equal(head(), "v1", "nothing was written");
  assert.equal(env.db.read("term_live/t1"), undefined);
  const req = await call(R.requests, "POST", { email: RHEA, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoon job", runId: "r1", versionId: "v1" } });
  assert.equal(req.status, 201, req.text);
});

test("STALE is per student: a change to that student since the page loaded is 409 naming who; another student's edit goes through", async () => {
  fresh();
  const first = await edit(BEA, { student: "x00000003", course: "95-703", to: "95-703 C", baseVersionId: "v1" });
  assert.equal(first.status, 201);
  const stale = await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 A", baseVersionId: "v1" });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.error, "The schedule just changed (by bea (BIDA)). Here's the latest; try again.");
  // x00000004 is untouched since v1: the edit applies on the current head
  const other = await edit(EDIE, { student: "x00000004", course: "95-891", to: "95-891 A", baseVersionId: "v1" });
  assert.equal(other.status, 201, other.text);
  assert.equal(placed(other.json.versionId, "x00000003", "95-703"), "95-703 C", "BEA's change is kept");
});

test("the checks of a change request apply: full section, time conflict, out of plan, out of scope, unknown section", async () => {
  fresh();
  const full = await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 A" });
  assert.equal(full.status, 409);
  assert.match(full.json.error, /95-703 A is full \(3 \/ 3\)/);
  const clash = await edit(EDIE, { student: "x00000001", course: "95-703", to: "95-703 C" });
  assert.equal(clash.status, 409);
  assert.match(clash.json.error, /clashes with 95-891 A/);
  const plan = await edit(EDIE, { student: "x00000001", course: "93-801", to: "93-801 A" });
  assert.equal(plan.status, 409);
  assert.match(plan.json.error, /not in x00000001's plan/);
  const scope = await edit(EDIE, { student: "x00000101", course: "95-703", to: "95-703 C" });
  assert.equal(scope.status, 403);
  assert.match(scope.json.error, /not a student in your programs/);
  const unknown = await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 Z" });
  assert.equal(unknown.status, 409);
  const noReason = await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C", reason: "" });
  assert.equal(noReason.status, 400);
  assert.equal(head(), "v1");
});

test("a final term asks for a change request; an archived term can't change; another term is outside the grant", async () => {
  fresh();
  env.seed("terms/t1", { ...env.db.read("terms/t1"), status: "final", finalRunId: "r1" });
  const fin = await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" });
  assert.equal(fin.status, 409);
  // round 10 (A9): on a FINAL term an advisor requests and an admin approves (a new version of the FINAL run)
  assert.equal(fin.json.error, "This term is final. Send a change request; an admin approves it on the Advisors tab.");
  env.seed("terms/t1", { ...env.db.read("terms/t1"), status: "archived" });
  const arch = await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" });
  assert.equal(arch.status, 409);
  assert.match(arch.json.error, /archived/);
  const other = await call(R.changes, "POST", { email: EDIE, params: { termId: "t2" }, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: "x y z", baseVersionId: "v1" } });
  assert.equal(other.status, 403);
});

test(`edits are limited to ${EDITS_PER_HOUR} an hour per advisor (persisted, reverts count too)`, async () => {
  fresh();
  const now = Date.now();
  env.seed(`edit_rate/${EDIE}`, { hits: Array.from({ length: EDITS_PER_HOUR }, (_, i) => now - i * 1000), updatedAt: now });
  const r = await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" });
  assert.equal(r.status, 429);
  assert.match(r.json.error, /^Direct edits are limited to 60 an hour\. Try again at .+ \(in [^)]+\)\.$/, "round 9 (QA A12): a clock time, not seconds");
  assert.equal((await revert(EDIE, "v1")).status, 429);
});

test("revert: the advisor's own head change is undone; an older one is moved back, re-checked; the log says reverted", async () => {
  fresh();
  const a = await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" });
  const back = await revert(EDIE, a.json.versionId);
  assert.equal(back.status, 201, back.text);
  const undo = env.db.read(`terms/t1/runs/r1/versions/${back.json.versionId}`);
  assert.deepEqual([undo.kind, undo.via], ["undo", "advisor"]);
  assert.equal(placed(back.json.versionId, "x00000003", "95-703"), "95-703 B");
  assert.equal(audit("advisor_edit_reverted").length, 1);
  assert.equal(audit("advisor_edit_reverted")[0].meta.revertOf, a.json.versionId);

  // an older change of theirs, with someone else's after it: reversed as a new move, the later change kept
  const b = await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" });
  const c = await edit(BEA, { student: "x00000004", course: "95-891", to: "95-891 A" });
  assert.equal(c.status, 201);
  const back2 = await revert(EDIE, b.json.versionId);
  assert.equal(back2.status, 201, back2.text);
  const v = env.db.read(`terms/t1/runs/r1/versions/${back2.json.versionId}`);
  assert.equal(v.kind, "move");
  assert.equal(placed(back2.json.versionId, "x00000003", "95-703"), "95-703 B");
  assert.equal(placed(back2.json.versionId, "x00000004", "95-891"), "95-891 A", "BEA's later change stays");
  // an add from "needs attention" reverted when it isn't the head: the course needs attention again
  const d = await edit(EDIE, { student: "x00000003", course: "95-891", to: "95-891 A" });
  await edit(BEA, { student: "x00000001", course: "95-703", to: "95-703 B" });
  const back3 = await revert(EDIE, d.json.versionId);
  assert.equal(back3.status, 201, back3.text);
  assert.equal(placed(back3.json.versionId, "x00000003", "95-891"), null);
  const unplaced = JSON.parse(gunzipSync(env.db.read(`terms/t1/runs/r1/versions/${back3.json.versionId}`).unplaced).toString());
  assert.ok(unplaced.some((u) => u[0] === "x00000003" && u[1] === "95-891"));
});

test("revert refuses someone else's change, a staff version, and a revert whose seat is gone", async () => {
  fresh();
  const a = await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" });
  const theirs = await revert(BEA, a.json.versionId);
  assert.equal(theirs.status, 403);
  assert.match(theirs.json.error, /only revert changes you made/);
  assert.equal((await revert(EDIE, "v1")).status, 403, "Erin's engine run is not theirs");
  // fill 95-703 B again (x00000001 A → B), then EDIE's older change can't go back to B
  const fill = await edit(BEA, { student: "x00000001", course: "95-703", to: "95-703 B" });
  assert.equal(fill.status, 201, fill.text);
  const blocked = await revert(EDIE, a.json.versionId);
  assert.equal(blocked.status, 409);
  assert.match(blocked.json.error, /^Can't revert this change now: 95-703 B is full \(3 \/ 3\)/);
  assert.equal((await revert(EDIE, "nosuchversion")).status, 404);
});

test("My changes lists only the caller's own versions, newest first; ?via=ask only Ask's; read-only sees none", async () => {
  fresh();
  const a = await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" });
  assert.equal((await edit(BEA, { student: "x00000001", course: "95-703", to: "95-703 B" })).status, 201);
  const b = await edit(EDIE, { student: "x00000004", course: "95-891", to: "95-891 A", via: "ask" });
  assert.equal(b.status, 201, b.text);
  assert.equal(audit("ask_change_applied").length, 1, "applied from Ask: its own audit action");
  const mine = await call(R.changes, "GET", { email: EDIE, params: t1 });
  assert.equal(mine.status, 200);
  assert.deepEqual(mine.json.changes.map((c) => c.id), [b.json.versionId, a.json.versionId]);
  assert.ok(mine.json.changes.every((c) => c.revertible));
  assert.ok(!mine.text.includes(BEA) && !mine.text.includes(fx.ERIN), "nobody else's change");
  const ask = await call(R.changes, "GET", { email: EDIE, params: t1, path: "/api/x?via=ask" });
  assert.deepEqual(ask.json.changes.map((c) => c.id), [b.json.versionId]);
  const ro = await call(R.changes, "GET", { email: RHEA, params: t1 });
  assert.deepEqual([ro.json.changes, ro.json.canEdit], [[], false]);
  // Ask's Undo audits ask_change_undone
  assert.equal((await revert(EDIE, b.json.versionId)).status, 201);
  assert.equal(audit("ask_change_undone").length, 1);
});

test("advisors never get History, a log, other people's versions, other programs or terms outside the grant (403 each)", async () => {
  fresh();
  await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" });
  const denied = [
    ["History: the run's versions", R.versions, "GET", { termId: "t1", runId: "r1" }],
    ["one version (anyone's)", R.version, "GET", { termId: "t1", runId: "r1", versionId: "v1" }],
    ["the term audit (audit, audit_client and audit_advisor)", R.audit, "GET", t1],
    ["access_log (staff list and log)", R.access, "GET", {}],
    ["the advisor log", R.advisors, "GET", {}],
    ["My changes of a term outside the grant", R.changes, "GET", { termId: "t2" }],
    ["My changes of another workspace's term", R.changes, "GET", { termId: "tother" }],
  ];
  for (const [what, mod, method, params] of denied) {
    const r = await call(mod, method, { email: EDIE, params });
    assert.equal(r.status, 403, `${what}: ${r.status} ${r.text}`);
  }
  // a MAM student can't be edited or reverted by a BIDA advisor
  assert.equal((await edit(EDIE, { student: "x00000102", course: "95-703", to: "95-703 C" })).status, 403);
  // a past term shows only while it is in the resolved grant: drop t1 from the grant and it is gone
  env.seed(`access/${EDIE}`, { ...env.db.read(`access/${EDIE}`), terms: ["t2"] });
  forgetNoAccess(EDIE);
  assert.equal((await call(R.changes, "GET", { email: EDIE, params: t1 })).status, 403);
});

test("an advisor later upgraded to Can edit keeps their pending requests pending (R5-12); Erin still decides them", async () => {
  fresh();
  const req = await call(R.requests, "POST", { email: ANN, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoon job", runId: "r1", versionId: "v1" } });
  assert.equal(req.status, 201);
  const up = await call(R.advisors, "POST", { email: fx.ERIN, body: { action: "permissions", email: ANN, access: "edit", download: true } });
  assert.equal(up.status, 200, up.text);
  assert.equal(env.db.read(`terms/t1/change_requests/${req.json.request.id}`).status, "pending");
  assert.equal(head(), "v1");
  // Erin's approval goes through the same check-apply-save path as a direct edit
  const ok = await call(R.staffRequests, "POST", { email: fx.ERIN, params: t1, body: { id: req.json.request.id, action: "approve" } });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(placed(head(), "x00000003", "95-703"), "95-703 C");
  // and now ANN may edit directly
  forgetNoAccess(ANN);
  const direct = await edit(ANN, { student: "x00000004", course: "95-891", to: "95-891 A" });
  assert.equal(direct.status, 201, direct.text);
});
