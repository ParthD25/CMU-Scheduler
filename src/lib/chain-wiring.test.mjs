// node --test src/lib/chain-wiring.test.mjs — round 6 §3.1 / §3.9: every write path and every served file of the Next
// server writes its chain entry, through the REAL route handlers on the in-memory Firestore. For each event: the
// entry exists with the right type, actor and target, the chain stays contiguous and verifies, and the head names the
// last entry. The entry is in the SAME transaction as the change: a failed business write appends nothing, a failed
// append writes nothing, and a retried transaction keeps the chain contiguous. Also §2.3 (a pending recipient's row
// can't be touched by any path) and §12 item 6 (removed and re-added staff see the adder's terms again). The
// reads/writes per request are measured here for the report.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess, QUOTA_MESSAGE } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { forgetPending, pendingRecipientMessage } = await import("./owner.ts");
const { HEAD_DOC, CHAIN_WRITE_FAILED } = await import("./audit-chain.ts");
const { joinedWorkspaceNote, workspaceRoleForStaff } = await import("./store.ts");
const { ymdIn } = await import("./advisors.ts");
const { Timestamp } = await import("firebase-admin/firestore");
const { actorFor, assertChainOk, assertUnchanged, chain, entriesAfter, failWrites, meter, seqOf, snapshot } = await import("./chain-test.mjs");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  me: await route("me"),
  terms: await route("terms"),
  term: await route("terms/[termId]"),
  runs: await route("terms/[termId]/runs"),
  run: await route("terms/[termId]/runs/[runId]"),
  restore: await route("terms/[termId]/runs/[runId]/restore"),
  versions: await route("terms/[termId]/runs/[runId]/versions"),
  datasets: await route("terms/[termId]/datasets"),
  mappings: await route("terms/[termId]/mappings"),
  choices: await route("terms/[termId]/choices"),
  audit: await route("terms/[termId]/audit"),
  staffRequests: await route("terms/[termId]/requests"),
  staffChanges: await route("terms/[termId]/changes"),
  staffRevert: await route("terms/[termId]/changes/revert"),
  access: await route("access"),
  advisors: await route("access/advisors"),
  workspaces: await route("workspaces"),
  members: await route("workspaces/[workspaceId]/members"),
  files: await route("files"),
  file: await route("files/[id]"),
  zip: await route("files/zip"),
  askPrefs: await route("ask/prefs"),
  advChanges: await route("advisor/terms/[termId]/changes"),
  advRevert: await route("advisor/terms/[termId]/changes/revert"),
  advRequests: await route("advisor/terms/[termId]/requests"),
  advFile: await route("advisor/terms/[termId]/files/[program]"),
};

const EDIE = "edie@school.edu"; // BIDA advisor, Can edit, downloads on
const ANN = "ann@school.edu"; // BIDA advisor, Read only, downloads on (legacy row)
const PAT = "pat@school.edu"; // a new staff member
const t1 = { termId: "t1" };
const r1 = { termId: "t1", runId: "r1" };

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed(`access/${EDIE}`, fx.advisorDoc(["BIDA"], { access: "edit", download: true, name: "Edie Advisor" }));
  for (const e of [EDIE, ANN, PAT, fx.ERIN, fx.ED, fx.SUPER, "old@school.edu", "newadv@school.edu", "vera@school.edu"]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
  forgetPending();
  return env;
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
const headOf = (runId = env.db.read("terms/t1").headRunId) => env.db.read(`terms/t1/runs/${runId}`).headVersionId;
const ok = (r, status = 200) => assert.equal(r.status, status, `${r.status} ${r.text.slice(0, 200)}`);
const futureYmd = () => ymdIn(new Date(Date.now() + 30 * 86_400_000));

/** Call `fn`, then return the entries it added (asserting at least one, the chain still valid). */
async function logged(what, fn, expectCount = null) {
  const since = seqOf(env);
  const r = await fn();
  const added = entriesAfter(env, since);
  assert.ok(added.length >= 1, `${what}: no chain entry (status ${r.status} ${r.text.slice(0, 160)})`);
  if (expectCount !== null) assert.equal(added.length, expectCount, `${what}: ${added.map((e) => e.type).join(", ")}`);
  assertChainOk(env, what);
  return { r, added, entry: added[0] };
}
const typesOf = (added) => added.map((e) => e.type);

const movedAssignments = () => fx.assignments().map((row) => (row[0] === "x00000003" && row[1] === "95-703" ? ["x00000003", "95-703", "95-703 C", false] : row));
const lock = (kind, student, course) =>
  call(R.versions, "POST", { email: fx.ERIN, params: { termId: "t1", runId: env.db.read("terms/t1").headRunId }, body: { kind, baseVersionId: headOf(), reason: "keep it", change: { student, course } } });
// ---------- the measured table (printed at the end; the integrator copies it into the report) ----------
const measured = [];
async function measure(label, fn) {
  const since = seqOf(env);
  const m = await meter(env, fn);
  measured.push({ label, reads: m.reads, writes: m.writes, entries: seqOf(env) - since, status: m.result.status });
  return m.result;
}

// ---------- schedule.* ----------
test("schedule.*: every version kind, a new run, finalize and undo final, label and restore write one entry each, in order", async () => {
  fresh();
  const erin = actorFor(fx.ERIN, "admin");
  const locked = await logged("lock", () => lock("lock", "x00000001", "95-703"), 1);
  ok(locked.r, 201);
  assert.equal(locked.entry.type, "schedule.lock");
  assert.deepEqual(locked.entry.actor, erin);
  assert.deepEqual(locked.entry.target, { termId: "t1", runId: "r1", versionId: locked.r.json.version.id, student: "x00000001" });
  assert.deepEqual([locked.entry.details.kind, locked.entry.details.change.from, locked.entry.details.change.to, locked.entry.details.via], ["lock", "95-703 A", "95-703 A", null]);
  assert.equal(locked.entry.route, "/api/x"); // the request's path (R6-24)
  assert.equal(locked.entry.method, "POST");
  const undone = await logged("undo", () => call(R.versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "undo", baseVersionId: headOf() } }), 1);
  assert.equal(undone.entry.type, "schedule.undo");
  assert.equal(undone.entry.details.fromVersionId, "v1");
  const moved = await measure("direct edit (createVersion move)", () =>
    call(R.versions, "POST", {
      email: fx.ERIN,
      params: r1,
      body: { kind: "move", baseVersionId: headOf(), reason: "afternoons", change: { student: "x00000003", course: "95-703" }, assignments: movedAssignments(), unplaced: fx.unplaced(), summary: fx.SUMMARY },
    }),
  );
  ok(moved, 201);
  const moveEntry = chain(env).at(-1);
  assert.equal(moveEntry.type, "schedule.move");
  assert.deepEqual(moveEntry.details.change, { student: "x00000003", course: "95-703", from: "95-703 B", to: "95-703 C" });
  assert.equal(moveEntry.details.reason, "afternoons");
  assert.deepEqual(moveEntry.details.headVersionId, { before: undone.r.json.version.id, after: moved.json.version.id });
  const labelled = await logged("label", () => call(R.run, "PATCH", { email: fx.ERIN, params: r1, body: { label: "the good one" } }), 1);
  assert.equal(labelled.entry.type, "schedule.label");
  assert.deepEqual(labelled.entry.details, { before: "", after: "the good one" });
  const final = await measure("finalize (patchRun)", () => call(R.run, "PATCH", { email: fx.ERIN, params: r1, body: { status: "final", baseVersionId: headOf() } }));
  ok(final);
  const finalEntry = chain(env).at(-1);
  assert.equal(finalEntry.type, "schedule.finalized");
  assert.deepEqual(finalEntry.target, { termId: "t1", runId: "r1", versionId: headOf() });
  const unfinal = await logged("undo final", () => call(R.run, "PATCH", { email: fx.ERIN, params: r1, body: { status: "draft" } }), 1);
  assert.equal(unfinal.entry.type, "schedule.unfinalized");
  assert.equal(unfinal.entry.details.termReopened, true);
  // the engine's real numbers: a decimal mean imbalance and a fractional build time (the chain takes whole numbers only)
  const summary = { ...fx.SUMMARY, meanMiniImbalanceUnits: 0.37 };
  const run = await measure("new run (createRun)", () =>
    call(R.runs, "POST", { email: fx.ERIN, params: t1, body: { kind: "engine", datasetId: "ds1", settings: {}, programs: [], baseRunId: "r1", assignments: fx.assignments(), unplaced: fx.unplaced(), summary, timingMs: 812.4 } }),
  );
  ok(run, 201);
  const runEntry = chain(env).at(-1);
  assert.equal(runEntry.type, "schedule.run_created");
  assert.deepEqual([runEntry.details.summary.meanMiniImbalanceUnits, runEntry.details.timingMs, runEntry.details.summary.unplaced], ["0.37", 812, 2]);
  assert.equal(run.json.run.timingMs, 812.4, "the run itself keeps the value as sent");
  assert.deepEqual(runEntry.target, { termId: "t1", runId: run.json.run.id, versionId: run.json.version.id });
  assert.deepEqual(runEntry.details.headRunId, { before: "r1", after: run.json.run.id });
  assert.equal(runEntry.details.kind, "engine");
  const restored = await logged("restore", () => call(R.restore, "POST", { email: fx.ERIN, params: r1, body: { baseRunId: run.json.run.id, reason: "back to run 1" } }), 1);
  ok(restored.r, 201);
  assert.equal(restored.entry.type, "schedule.restore");
  assert.deepEqual([restored.entry.details.fromRunId, restored.entry.target.runId, restored.entry.details.reason], ["r1", restored.r.json.run.id, "back to run 1"]);
  // the whole sequence: one entry per request, contiguous, verified
  assert.deepEqual(typesOf(chain(env)), ["schedule.lock", "schedule.undo", "schedule.move", "schedule.label", "schedule.finalized", "schedule.unfinalized", "schedule.run_created", "schedule.restore"]);
  // finalize and label in ONE call: two events, one append, still contiguous
  const both = await logged("finalize and label", () => call(R.run, "PATCH", { email: fx.ERIN, params: { termId: "t1", runId: restored.r.json.run.id }, body: { status: "final", baseVersionId: headOf(), label: "final label" } }), 2);
  assert.deepEqual(typesOf(both.added), ["schedule.finalized", "schedule.label"]);
});

test("advisor edit and revert, Ask apply and undo: ONE entry per committed edit with `via` in the details, citations recorded", async () => {
  fresh();
  const edit = await logged("advisor edit", () => call(R.advChanges, "POST", { email: EDIE, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons", baseVersionId: "v1" } }), 1);
  ok(edit.r, 201);
  assert.equal(edit.entry.type, "schedule.advisor_edit");
  assert.deepEqual(edit.entry.actor, actorFor(EDIE, "advisor"));
  assert.deepEqual(edit.entry.target, { termId: "t1", runId: "r1", versionId: edit.r.json.versionId, student: "x00000003", program: "BIDA" });
  assert.deepEqual([edit.entry.details.via, edit.entry.details.kind, edit.entry.details.change.from, edit.entry.details.change.to], ["advisor", "move", "95-703 B", "95-703 C"]);
  const revert = await logged("advisor revert", () => call(R.advRevert, "POST", { email: EDIE, params: t1, body: { versionId: edit.r.json.versionId } }), 1);
  ok(revert.r, 201);
  assert.equal(revert.entry.type, "schedule.advisor_revert");
  assert.deepEqual([revert.entry.details.via, revert.entry.details.kind, revert.entry.details.revertOf], ["advisor", "undo", edit.r.json.versionId]);
  // staff Ask: apply with the proposal's citations, then undo
  const citations = ["x00000003 · BIDA · 95-703 B", "95-703 C · TR 9:00 · 0/1"];
  const applied = await logged("ask apply", () => call(R.staffChanges, "POST", { email: fx.ERIN, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: "asked", baseVersionId: headOf(), citations } }), 1);
  ok(applied.r, 201);
  assert.equal(applied.entry.type, "schedule.ask_applied");
  assert.deepEqual([applied.entry.details.via, applied.entry.details.citations], ["ask", citations]);
  const askUndo = await logged("ask undo", () => call(R.staffRevert, "POST", { email: fx.ERIN, params: t1, body: { versionId: applied.r.json.versionId, citations: ["the row"] } }), 1);
  ok(askUndo.r, 201);
  assert.equal(askUndo.entry.type, "schedule.ask_undone");
  assert.deepEqual([askUndo.entry.details.via, askUndo.entry.details.citations, askUndo.entry.details.revertOf], ["ask", ["the row"], applied.r.json.versionId]);
  // an advisor's change applied from Ask: the same type, via "ask"
  const advAsk = await logged("advisor ask apply", () => call(R.advChanges, "POST", { email: EDIE, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: "From Ask", baseVersionId: headOf(), via: "ask", citations: ["c1"] } }), 1);
  ok(advAsk.r, 201);
  assert.deepEqual([advAsk.entry.type, advAsk.entry.details.via, advAsk.entry.details.citations], ["schedule.ask_applied", "ask", ["c1"]]);
  // malformed citations are dropped, never refused, and over-long ones are cut
  const sloppy = await logged("sloppy citations", () => call(R.advRevert, "POST", { email: EDIE, params: t1, body: { versionId: advAsk.r.json.versionId, citations: [42, "", "x".repeat(300)] } }), 1);
  ok(sloppy.r, 201);
  assert.deepEqual(sloppy.entry.details.citations, ["x".repeat(200)]);
});

// ---------- request.* ----------
test("request.created / withdrawn / decided (reject and approve); the approval's version names the request", async () => {
  fresh();
  const ask = (body) => call(R.advRequests, "POST", { email: ANN, params: t1, body: { reason: "needs python", ...body } });
  const created = await measure("change request: create", () => ask({ student: "x00000004", course: "95-891", to: "95-891 A" }));
  ok(created, 201);
  const c = chain(env).at(-1);
  assert.equal(c.type, "request.created");
  assert.deepEqual(c.actor, actorFor(ANN, "advisor"));
  assert.deepEqual(c.target, { termId: "t1", runId: "r1", versionId: "v1", email: ANN, student: "x00000004", program: "BIDA" });
  assert.deepEqual([c.details.requestId, c.details.course, c.details.to, c.details.reason], [created.json.request.id, "95-891", "95-891 A", "needs python"]);
  const second = await ask({ student: "x00000003", course: "95-703", to: "95-703 C" });
  ok(second, 201);
  const withdrawn = await logged("withdraw", () => ask({ action: "withdraw", id: second.json.request.id }), 1);
  assert.equal(withdrawn.entry.type, "request.withdrawn");
  assert.deepEqual([withdrawn.entry.details.requestId, withdrawn.entry.details.after], [second.json.request.id, "withdrawn"]);
  const third = await ask({ student: "x00000003", course: "95-703", to: "95-703 C" });
  const rejected = await logged("reject", () => call(R.staffRequests, "POST", { email: fx.ERIN, params: t1, body: { id: third.json.request.id, action: "reject", note: "no seats for now" } }), 1);
  ok(rejected.r);
  assert.equal(rejected.entry.type, "request.decided");
  assert.deepEqual(rejected.entry.actor, actorFor(fx.ERIN, "admin"));
  assert.deepEqual([rejected.entry.details.decision, rejected.entry.details.note, rejected.entry.details.requester, rejected.entry.target.email], ["rejected", "no seats for now", ANN, ANN]);
  const since = seqOf(env);
  const approved = await measure("change request: approve", () => call(R.staffRequests, "POST", { email: fx.ERIN, params: t1, body: { id: created.json.request.id, action: "approve" } }));
  ok(approved);
  const added = entriesAfter(env, since);
  assert.deepEqual(typesOf(added), ["schedule.add", "request.decided"], "the version's entry, then the decision's");
  assert.deepEqual([added[0].details.requestId, added[0].details.via, added[0].details.requester, added[0].target.student], [created.json.request.id, "request", ANN, "x00000004"]);
  assert.deepEqual([added[1].details.decision, added[1].details.applied, added[1].target.versionId], ["approved", approved.json.applied, approved.json.applied.versionId]);
  assertChainOk(env);
});

// ---------- access.* and workspace.* ----------
test("access.*: staff add joins the adder's workspace, role / permissions / name changes, remove drops memberships; advisor rows; expired_seen", async () => {
  fresh();
  const superActor = actorFor(fx.SUPER, "superadmin", { owner: true });
  const since = seqOf(env);
  const add = await measure("access add (staff)", () => call(R.access, "POST", { email: fx.SUPER, body: { action: "add", email: PAT, role: "admin", name: "Pat" } }));
  ok(add, 201);
  const added = entriesAfter(env, since);
  // the App owner had no workspace yet: it is created first (its own transaction), then the add
  assert.deepEqual(typesOf(added), ["workspace.created", "access.added", "workspace.member_added"]);
  assert.deepEqual(added[0].actor, superActor);
  assert.deepEqual(added[1].target, { email: PAT });
  assert.deepEqual([added[1].details.role, added[1].details.name, added[1].details.download, added[1].details.wasAdvisor], ["admin", "Pat", true, false]);
  const ownerWs = added[0].target.workspaceId;
  assert.deepEqual(added[2].target, { workspaceId: ownerWs, email: PAT });
  assert.deepEqual([added[2].details.role, added[2].details.via], ["admin", "access_add"]);
  assert.equal(env.db.read(`workspaces/${ownerWs}/members/${PAT}`).role, "admin");
  assert.deepEqual(env.db.read(`users/${PAT}`).workspaceIds, [ownerWs]);
  assert.match(add.json.workspaceNote, /joined owner's workspace \(admin\)/);
  // the same transaction: the three docs of the add and its two entries (plus the head) in one commit
  const addMeter = await meter(env, () => call(R.access, "POST", { email: fx.SUPER, body: { action: "add", email: "vera@school.edu", role: "viewer" } }));
  ok(addMeter.result, 201);
  assert.deepEqual(
    addMeter.written.filter((p) => !p.startsWith("audit_chain/") && p !== HEAD_DOC).sort(),
    [`access/vera@school.edu`, `access_log/${addMeter.written.find((p) => p.startsWith("access_log/")).split("/")[1]}`, `users/vera@school.edu`, `workspaces/${ownerWs}/members/vera@school.edu`].sort(),
  );
  assert.equal(workspaceRoleForStaff("viewer"), "editor", "a viewer's read-only lives on the staff row (R5-13)");
  // role change: editor → viewer is a role change AND a permissions change (edit → read only)
  const demote = await logged("demote", () => call(R.access, "POST", { email: fx.SUPER, body: { action: "update", email: fx.ED, role: "viewer" } }), 3);
  ok(demote.r);
  assert.deepEqual(typesOf(demote.added), ["access.role_changed", "access.permissions_changed", "auth.sessions_revoked"]);
  assert.deepEqual(demote.added[0].details, { before: "editor", after: "viewer" });
  assert.deepEqual(demote.added[1].details, { before: { canEdit: true, canDownload: true }, after: { canEdit: false, canDownload: true } });
  const dl = await logged("download off", () => call(R.access, "POST", { email: fx.SUPER, body: { action: "update", email: fx.ED, download: false } }), 1);
  assert.deepEqual([dl.entry.type, dl.entry.details.after.canDownload], ["access.permissions_changed", false]);
  const named = await logged("name only", () => call(R.access, "POST", { email: fx.SUPER, body: { action: "update", email: fx.ERIN, role: "admin", name: "Erin L." } }), 1);
  assert.deepEqual([named.entry.type, named.entry.details.name], ["access.updated", { before: "Erin", after: "Erin L." }]);
  // remove: the row, ask_prefs, every membership (ws1) in one transaction; the revoke after it (best effort)
  env.seed(`ask_prefs/${fx.ED}`, { defaultTermId: "t1", intents: {} });
  const rmSince = seqOf(env);
  const rm = await measure("access remove (staff)", () => call(R.access, "POST", { email: fx.SUPER, body: { action: "remove", email: fx.ED } }));
  ok(rm);
  const rmAdded = entriesAfter(env, rmSince);
  assert.deepEqual(typesOf(rmAdded), ["access.removed", "workspace.member_removed", "auth.sessions_revoked"]);
  assert.deepEqual([rmAdded[0].details.previousRole, rmAdded[0].details.workspaces, rmAdded[1].target], ["viewer", ["ws1"], { workspaceId: "ws1", email: fx.ED }]);
  assert.equal(env.db.read(`workspaces/ws1/members/${fx.ED}`), undefined);
  assert.equal(env.db.read(`ask_prefs/${fx.ED}`), undefined);
  assert.deepEqual(env.db.read(`users/${fx.ED}`).workspaceIds, []);
  // an advisor row that becomes staff: the advisor removal and the staff add, two events in one append
  const conv = await logged("advisor becomes staff", () => call(R.access, "POST", { email: fx.SUPER, body: { action: "add", email: ANN, role: "editor" } }));
  ok(conv.r, 201);
  assert.deepEqual(typesOf(conv.added), ["access.removed", "access.added", "workspace.member_added"]);
  assert.deepEqual([conv.added[0].details.via, conv.added[0].details.programs, conv.added[1].details.wasAdvisor], ["staff_add", ["BIDA"], true]);
  // advisor rows (Access › Advisors), by Erin
  const erin = actorFor(fx.ERIN, "admin");
  const advAdd = await logged("advisor add", () => call(R.advisors, "POST", { email: fx.ERIN, body: { action: "add", email: "newadv@school.edu", programs: ["BIDA"], terms: ["t1"], newestTermOnly: false, expiresYmd: futureYmd(), access: "read", download: false } }), 1);
  ok(advAdd.r, 201);
  assert.deepEqual([advAdd.entry.type, advAdd.entry.actor, advAdd.entry.target], ["access.added", erin, { email: "newadv@school.edu", workspaceId: "ws1" }]);
  assert.deepEqual([advAdd.entry.details.role, advAdd.entry.details.programs, advAdd.entry.details.access, advAdd.entry.details.via], ["advisor", ["BIDA"], "read", "access_advisors"]);
  const ext = await logged("advisor extend", () => call(R.advisors, "POST", { email: fx.ERIN, body: { action: "extend", email: "newadv@school.edu", programs: ["MAM"] } }), 1);
  assert.deepEqual([ext.entry.type, ext.entry.details.before.programs, ext.entry.details.after.programs], ["access.extended", ["BIDA"], ["BIDA", "MAM"]]);
  const perms = await logged("advisor permissions", () => call(R.advisors, "POST", { email: fx.ERIN, body: { action: "permissions", email: "newadv@school.edu", access: "edit" } }), 1);
  assert.deepEqual([perms.entry.type, perms.entry.details.before, perms.entry.details.after], ["access.permissions_changed", { access: "read", download: false }, { access: "edit", download: false }]);
  const advRm = await logged("advisor remove", () => call(R.advisors, "POST", { email: fx.ERIN, body: { action: "remove", email: "newadv@school.edu" } }), 2);
  assert.deepEqual(typesOf(advRm.added), ["access.removed", "auth.sessions_revoked"]);
  assert.deepEqual([advRm.added[0].details.previousRole, advRm.added[0].details.programs, advRm.added[0].target.workspaceId], ["advisor", ["BIDA", "MAM"], "ws1"]);
  // an expired advisor signs in: the denied sign-in, then access.expired_seen once (a second sign-in adds nothing of it)
  const seen = await logged("expired seen", () => call(R.me, "GET", { email: "old@school.edu" }), 2);
  assert.deepEqual(typesOf(seen.added), ["auth.sign_in_denied", "access.expired_seen"]);
  assert.deepEqual([seen.added[1].actor.role, seen.added[1].target.email, seen.added[1].details.role], [null, "old@school.edu", "advisor"]);
  const againSince = seqOf(env);
  ok(await call(R.me, "GET", { email: "old@school.edu" }));
  assert.ok(!entriesAfter(env, againSince).some((e) => e.type === "access.expired_seen"), "recorded once per grant");
  assertChainOk(env);
});

test("workspace.*: invite and remove a member (one transaction each), the first-visit personal workspace", async () => {
  fresh();
  env.seed(`access/${PAT}`, { role: "editor", name: null, addedBy: fx.SUPER, addedAt: fx.past(1), updatedBy: fx.SUPER, updatedAt: fx.past(1) });
  const invited = await logged("invite", () => call(R.members, "POST", { email: fx.ERIN, params: { workspaceId: "ws1" }, body: { email: PAT, role: "editor" } }), 1);
  ok(invited.r, 201);
  assert.deepEqual([invited.entry.type, invited.entry.actor, invited.entry.target], ["workspace.member_added", actorFor(fx.ERIN, "admin"), { workspaceId: "ws1", email: PAT }]);
  assert.deepEqual([invited.entry.details.role, invited.entry.details.before, invited.entry.details.via], ["editor", null, "invite"]);
  assert.deepEqual(env.db.read(`users/${PAT}`).workspaceIds, ["ws1"]);
  const removed = await logged("remove member", () => call(R.members, "POST", { email: fx.ERIN, params: { workspaceId: "ws1" }, body: { action: "remove", email: PAT } }), 1);
  ok(removed.r);
  assert.deepEqual([removed.entry.type, removed.entry.details], ["workspace.member_removed", { role: "editor", via: "members" }]);
  assert.equal(env.db.read(`workspaces/ws1/members/${PAT}`), undefined);
  assert.deepEqual(env.db.read(`users/${PAT}`).workspaceIds, []);
  // the App owner's first visit creates their personal workspace with its entry; the second visit creates nothing
  const first = await logged("personal workspace", () => call(R.workspaces, "GET", { email: fx.SUPER }), 1);
  ok(first.r);
  assert.deepEqual([first.entry.type, first.entry.details.personal, first.entry.target.email], ["workspace.created", true, fx.SUPER]);
  forgetWorkspaces(fx.SUPER);
  const since = seqOf(env);
  ok(await call(R.workspaces, "GET", { email: fx.SUPER }));
  assert.equal(seqOf(env), since, "no second workspace, no second entry");
  assertChainOk(env);
});

// ---------- term.*, data.import, choices ----------
test("term.created / updated / archived / soft_deleted; data.import for a dataset, a mapping and a choice sync; choices set and undone", async () => {
  fresh();
  const created = await measure("term create", () => call(R.terms, "POST", { email: fx.ERIN, body: { season: "Fall", year: 2029, dataMode: "synthetic" } }));
  ok(created, 201);
  const c = chain(env).at(-1);
  assert.deepEqual([c.type, c.target, c.details.name, c.details.year], ["term.created", { termId: created.json.term.id, workspaceId: "ws1" }, "Fall 2029", 2029]);
  const upd = await logged("term update", () => call(R.term, "PATCH", { email: fx.ED, params: t1, body: { advisorEmails: { BIDA: "lead@school.edu" } } }), 1);
  ok(upd.r);
  assert.deepEqual([upd.entry.type, upd.entry.actor.role, upd.entry.details], ["term.updated", "editor", { fields: ["advisorEmails"], advisorEmailPrograms: ["BIDA"] }]);
  const secret = await logged("secret verifier", () => call(R.term, "PATCH", { email: fx.ED, params: t1, body: { secretVerifier: "ab".repeat(32) } }), 1);
  ok(secret.r);
  assert.deepEqual(secret.entry.details, { fields: ["secretVerifier"], secretVerifier: "set" });
  assert.ok(!JSON.stringify(secret.entry).includes("ab".repeat(32)), "the verifier's value is never in the chain");
  const arch = await logged("archive", () => call(R.term, "PATCH", { email: fx.ERIN, params: { termId: "t2" }, body: { status: "archived" } }), 1);
  ok(arch.r);
  assert.deepEqual([arch.entry.type, arch.entry.details], ["term.archived", { name: "Fall 2026", before: "open", after: "archived" }]);
  const del = await logged("soft delete", () => call(R.term, "PATCH", { email: fx.ERIN, params: { termId: "t2" }, body: { status: "deleted", confirmName: "Fall 2026" } }), 1);
  ok(del.r);
  assert.deepEqual([del.entry.type, del.entry.details.after, del.entry.target.workspaceId], ["term.soft_deleted", "deleted", "ws1"]);
  // a dataset upload: created once; the same bytes again write nothing and log nothing
  const ds = fx.dataset();
  ds.students.push({ andrewId: "x00000009", program: "BIDA", name: "New Student" });
  const upload = () =>
    call(R.datasets, "POST", {
      email: fx.ERIN,
      params: t1,
      body: { dataset: ds, importReport: { errors: [], warnings: [] }, inputs: { students: { filename: "students.xlsx", sha256: "a".repeat(64), rows: 7, columns: ["Andrew ID", "Program"], mapping: { andrewId: "Andrew ID" }, mappingName: null, droppedColumns: ["Phone"] } } },
    });
  const up = await measure("dataset upload (createDataset)", upload);
  ok(up, 201);
  const u = chain(env).at(-1);
  assert.deepEqual([u.type, u.target, u.details.what, u.details.datasetId, u.details.created, u.details.files, u.details.students], ["data.import", { termId: "t1" }, "dataset_uploaded", up.json.datasetId, true, { students: "students.xlsx" }, 7]);
  assert.ok(!JSON.stringify(u).includes("x00000009"), "no student in the chain");
  const sameSince = seqOf(env);
  ok(await upload(), 201);
  assert.equal(seqOf(env), sameSince, "the same dataset again: nothing written, nothing logged");
  const map = await logged("mapping", () => call(R.mappings, "POST", { email: fx.ERIN, params: t1, body: { name: "Registrar", kind: "sections", mapping: { course: "Course", section: "Sec" } } }), 1);
  ok(map.r);
  assert.deepEqual(map.entry.details, { what: "mapping_saved", name: "Registrar", kind: "sections", replaced: false, fields: 2 });
  const items = [{ id: "BIDA|95-703+95-704", program: "BIDA", courses: ["95-703", "95-704"] }];
  const sync = await logged("choices sync", () => call(R.choices, "POST", { email: fx.ERIN, params: t1, body: { action: "sync", items } }), 1);
  ok(sync.r);
  assert.deepEqual([sync.entry.type, sync.entry.details.what, sync.entry.details.count], ["data.import", "choices_synced", 1]);
  const set = await logged("choices set", () => call(R.choices, "POST", { email: fx.ERIN, params: t1, body: { action: "set", picks: [{ itemId: "BIDA|95-703+95-704", pick: "95-703" }] } }), 1);
  ok(set.r);
  assert.deepEqual([set.entry.type, set.entry.details.picks], ["schedule.choices_set", [{ itemId: "BIDA|95-703+95-704", program: "BIDA", pick: "95-703", previous: null }]]);
  const undo = await logged("choices undo", () => call(R.choices, "POST", { email: fx.ERIN, params: t1, body: { action: "undo", itemIds: ["BIDA|95-703+95-704"] } }), 1);
  ok(undo.r);
  assert.deepEqual([undo.entry.type, undo.entry.details.items[0].pick], ["schedule.choices_undone", "95-703"]);
  const nothingSince = seqOf(env);
  ok(await call(R.choices, "POST", { email: fx.ERIN, params: t1, body: { action: "undo", itemIds: ["BIDA|95-703+95-704"] } }));
  assert.equal(seqOf(env), nothingSince, "nothing to undo: nothing written, nothing logged");
  assertChainOk(env);
});

// ---------- data.export ----------
test("data.export: every served file (Files, a zip, the advisor workbook) is logged BEFORE the bytes go out, with the filename", async () => {
  fresh();
  const file = await measure("file download (GET /api/files/[id])", () => call(R.file, "GET", { email: fx.ERIN, params: { id: "fbida" }, path: "/api/files/fbida" }));
  ok(file);
  assert.equal(file.text, "PK fake workbook for BIDA");
  const f = chain(env).at(-1);
  assert.deepEqual([f.type, f.actor, f.target], ["data.export", actorFor(fx.ERIN, "admin"), { workspaceId: "ws1", termId: "t1", runId: "r1", program: "BIDA", file: "Fall-2027-BIDA-advisor_BIDA-20271001.xlsx" }]);
  assert.deepEqual([f.details.source, f.details.size], ["files", 25]);
  const meta = seqOf(env);
  ok(await call(R.file, "GET", { email: fx.ERIN, params: { id: "fbida" }, path: "/api/files/fbida?meta=1" }));
  assert.equal(seqOf(env), meta, "details only: no file, no entry");
  const zip = await logged("zip", () => call(R.zip, "GET", { email: fx.ERIN, path: "/api/files/zip?year=2027&program=BIDA" }), 1);
  ok(zip.r);
  assert.deepEqual([zip.entry.type, zip.entry.target, zip.entry.details.files, zip.entry.details.count], ["data.export", { workspaceId: "ws1", file: "2027-BIDA.zip" }, ["2027/BIDA/Fall-2027-BIDA-advisor_BIDA-20271001.xlsx"], 1]);
  const wb = await measure("advisor workbook download", () => call(R.advFile, "GET", { email: ANN, params: { termId: "t1", program: "BIDA" } }));
  ok(wb);
  assert.equal(wb.text, "PK fake workbook for BIDA");
  const w = chain(env).at(-1);
  assert.deepEqual([w.type, w.actor, w.target], ["data.export", actorFor(ANN, "advisor"), { termId: "t1", runId: "r1", workspaceId: "ws1", program: "BIDA", file: "Fall-2027-BIDA-advisor_BIDA-20271001.xlsx" }]);
  assert.equal(w.details.source, "advisor_workbook");
  assertChainOk(env);
});

test("data.export_client_reported: the browser's claim, once per claim (a repeat adds no entry); acknowledge and mark_sent", async () => {
  fresh();
  const claim = () => call(R.audit, "POST", { email: "vera@school.edu", params: t1, body: { action: "export", runId: "r1", versionId: "v1", file: "schedule.xlsx" } });
  env.seed("access/vera@school.edu", { role: "viewer", name: null, download: true, addedBy: fx.SUPER, addedAt: fx.past(10), updatedBy: fx.SUPER, updatedAt: fx.past(10) });
  env.seed("workspaces/ws1/members/vera@school.edu", { role: "editor", invitedBy: fx.ERIN, createdAt: fx.past(5) });
  const first = await meter(env, claim);
  ok(first.result, 201);
  const e = chain(env).at(-1);
  assert.deepEqual([e.type, e.actor.role, e.target, e.details], ["data.export_client_reported", "viewer", { termId: "t1", runId: "r1", versionId: "v1", file: "schedule.xlsx" }, { action: "export", file: "schedule.xlsx", claimedBy: "browser" }]);
  assert.deepEqual(first.written.filter((p) => p.startsWith("terms/")).length, 1, "the audit_client doc, in the same commit as the entry");
  const again = await meter(env, claim);
  ok(again.result, 201);
  assert.equal(again.writes, 0, "a repeat claim with the same id writes nothing");
  assert.equal(again.result.json.event.id, first.result.json.event.id);
  const ids = await logged("copy ids", () => call(R.audit, "POST", { email: fx.ERIN, params: t1, body: { action: "copy_ids", runId: "r1", versionId: "v1", sectionKey: "95-703 A" } }), 1);
  assert.deepEqual([ids.entry.type, ids.entry.details.sectionKey], ["data.export_client_reported", "95-703 A"]);
  const ack = await logged("acknowledge", () => call(R.audit, "POST", { email: fx.ERIN, params: t1, body: { action: "acknowledge", runId: "r1", versionId: "v1", item: "practice" } }), 1);
  assert.deepEqual([ack.entry.type, ack.entry.details.item], ["term.acknowledged", "practice"]);
  // a problem table's pattern id is an item too, accepted for this run (the browser reads acks by runId)
  const pattern = await logged("acknowledge a pattern", () => call(R.audit, "POST", { email: fx.ERIN, params: t1, body: { action: "acknowledge", runId: "r1", versionId: "v1", item: "conflict:95-703 A|95-891 A" } }), 1);
  assert.deepEqual([pattern.entry.type, pattern.entry.details.item, pattern.r.json.event.runId, pattern.r.json.event.meta.item], ["term.acknowledged", "conflict:95-703 A|95-891 A", "r1", "conflict:95-703 A|95-891 A"]);
  ok(await call(R.audit, "POST", { email: fx.ERIN, params: t1, body: { action: "acknowledge", runId: "r1", versionId: "v1", item: "anything:x" } }), 400, "an item is a pre-flight check or a problem id");
  // a problem id must name a pattern the version has: no free text reaches the audit log or the chain
  ok(await call(R.audit, "POST", { email: fx.ERIN, params: t1, body: { action: "acknowledge", runId: "r1", versionId: "v1", item: "conflict:95-703 A|99-999 Z" } }), 400, "a section the version does not assign");
  ok(await call(R.audit, "POST", { email: fx.ERIN, params: t1, body: { action: "acknowledge", runId: "r1", versionId: "v1", item: "conflict:95-891 A|95-703 A" } }), 400, "not in hardConflicts' sorted order");
  ok(await call(R.audit, "POST", { email: fx.ERIN, params: t1, body: { action: "acknowledge", runId: "r1", versionId: "v1", item: "unplaced:95-891|some other reason" } }), 400, "a reason the version's unplaced rows do not carry");
  ok(await call(R.audit, "POST", { email: fx.ERIN, params: t1, body: { action: "acknowledge", runId: "r1", versionId: "v1", item: `warning:${"x".repeat(40)}` } }), 400, "warnings are not acknowledged");
  ok(await call(R.audit, "POST", { email: fx.ERIN, params: t1, body: { action: "acknowledge", runId: "r1", versionId: "v1", item: "unplaced:95-891|no seat" } }), 201, "an unplaced row the version has");
  // review of #170: a long "requirement not met" row is accepted on the id the table gives it (problem-id.ts
  // unplacedProblemId: 188 characters and a digest of the whole reason), the id the server works out from the stored
  // row; the first 200 characters alone name no row of that kind, since two such rows may share them
  const { unplacedProblemId } = await import("./problem-id.ts");
  const { gzipSync } = await import("node:zlib");
  const unmet = "95-891 A from the Master sheet clashed with 95-703 A (both meet TR 9:00 AM–10:20 AM) and was not kept; requirement not met: this student still needs 95-891 or 95-703, and the build added no course for it. 95-891 is an alternative to 95-712, which the student already takes, so it would be a second course of one requirement.";
  const v1 = env.db.read("terms/t1/runs/r1/versions/v1");
  env.seed("terms/t1/runs/r1/versions/v1", { ...v1, unplaced: gzipSync(Buffer.from(JSON.stringify([...fx.unplaced(), ["x00000003", "95-891", unmet]]))) });
  const unmetId = unplacedProblemId("95-891", unmet);
  assert.notEqual(unmetId, `unplaced:95-891|${unmet.slice(0, 200)}`);
  ok(await call(R.audit, "POST", { email: fx.ERIN, params: t1, body: { action: "acknowledge", runId: "r1", versionId: "v1", item: `unplaced:95-891|${unmet.slice(0, 200)}` } }), 400, "the first 200 characters are not this row's id");
  const accepted = await logged("acknowledge a requirement-not-met line", () => call(R.audit, "POST", { email: fx.ERIN, params: t1, body: { action: "acknowledge", runId: "r1", versionId: "v1", item: unmetId } }), 1);
  assert.deepEqual([accepted.r.status, accepted.entry.details.item], [201, unmetId]);
  // round 6: so is a long reason of any other kind (a released row's clash, then its seats): the id an acknowledgement
  // named before (its first 200 characters) names no row now, so that row asks again once
  const seats = "95-891 A from the Master sheet clashed with 95-703 A (both meet TR 9:00 AM–10:20 AM) and was not kept; no seat for this student in 95-891 — A blocked by 95-703 A (locked); B full (10 / 10 in R1 (10 seats)). No other section of 95-891 fits this student's week; move one of the clashing courses instead.";
  assert.ok(seats.length > 200 && !seats.includes("requirement not met:"));
  const v1b = env.db.read("terms/t1/runs/r1/versions/v1");
  env.seed("terms/t1/runs/r1/versions/v1", { ...v1b, unplaced: gzipSync(Buffer.from(JSON.stringify([...fx.unplaced(), ["x00000003", "95-891", unmet], ["x00000004", "95-891", seats]]))) });
  const seatsId = unplacedProblemId("95-891", seats);
  assert.ok(seatsId.startsWith(`unplaced:95-891|${seats.slice(0, 188)}~`) && seatsId.length === "unplaced:95-891|".length + 200, seatsId);
  ok(await call(R.audit, "POST", { email: fx.ERIN, params: t1, body: { action: "acknowledge", runId: "r1", versionId: "v1", item: `unplaced:95-891|${seats.slice(0, 200)}` } }), 400, "the first 200 characters are not this row's id either");
  const acceptedSeats = await logged("acknowledge a long seat line", () => call(R.audit, "POST", { email: fx.ERIN, params: t1, body: { action: "acknowledge", runId: "r1", versionId: "v1", item: seatsId } }), 1);
  assert.deepEqual([acceptedSeats.r.status, acceptedSeats.entry.details.item], [201, seatsId]);
  const sent = await logged("mark sent", () => call(R.audit, "POST", { email: fx.ERIN, params: t1, body: { action: "mark_sent", runId: "r1", versionId: "v1", program: "BIDA" } }), 1);
  assert.deepEqual([sent.entry.type, sent.entry.target.program], ["term.marked_sent", "BIDA"]);
  assertChainOk(env);
});

test("a deleted term: a super admin's claim of its audit .xlsx is recorded; nothing else is, and nobody else's", async () => {
  fresh();
  env.seed("terms/t1", { ...env.db.read("terms/t1"), status: "deleted", deletedBy: fx.ERIN });
  env.seed("workspaces/ws1/members/" + fx.SUPER, { role: "admin", invitedBy: fx.ERIN, createdAt: fx.past(5) });
  const claim = (email, body) => call(R.audit, "POST", { email, params: t1, body: { action: "export", runId: "r1", versionId: "v1", ...body } });
  const got = await logged("deleted-term audit claim", () => claim(fx.SUPER, { file: "audit.xlsx" }), 1);
  ok(got.r, 201);
  assert.deepEqual([got.entry.type, got.entry.actor.role, got.entry.target.file], ["data.export_client_reported", "superadmin", "audit.xlsx"]);
  const since = seqOf(env);
  assert.equal((await claim(fx.SUPER, { file: "schedule.xlsx" })).status, 404, "any other file of a deleted term: not found");
  assert.equal((await claim(fx.ERIN, { file: "audit.xlsx" })).status, 404, "an admin who isn't a super admin: not found");
  assert.equal(seqOf(env), since, "the refusals log nothing");
});

test("ask.prefs_cleared, in the Clear's own transaction; an empty Clear writes and logs nothing", async () => {
  fresh();
  env.seed(`ask_prefs/${fx.ERIN}`, { uid: env.uidOf(fx.ERIN), defaultTermId: "t1", intents: { summary: 2, conflicts: 1 } });
  const cleared = await logged("clear", () => call(R.askPrefs, "DELETE", { email: fx.ERIN }), 1);
  ok(cleared.r);
  assert.deepEqual([cleared.entry.type, cleared.entry.target, cleared.entry.details], ["ask.prefs_cleared", { email: fx.ERIN }, { intents: 2, hadTerm: true }]);
  assert.equal(env.db.read(`ask_prefs/${fx.ERIN}`), undefined);
  const since = seqOf(env);
  const m = await meter(env, () => call(R.askPrefs, "DELETE", { email: fx.ERIN }));
  ok(m.result);
  assert.deepEqual([m.writes, seqOf(env)], [0, since]);
});

test("filed documents: workspace.file_filed / file_failed / file_deleted, each with its doc in one transaction", async () => {
  fresh();
  const filed = await logged("file", () =>
    call(R.files, "POST", { email: fx.ERIN, body: { year: 2027, program: "BIDA", filename: "notes.csv", contentType: "text/csv", data: Buffer.from("a,b\n1,2\n").toString("base64"), source: "manual" } }),
  );
  ok(filed.r, 201);
  const f = filed.added.find((e) => e.type === "workspace.file_filed");
  assert.ok(f, typesOf(filed.added).join());
  assert.deepEqual([f.target, f.details.size, f.details.source, f.details.backend], [{ workspaceId: "ws1", program: "BIDA", file: "notes.csv" }, 8, "manual", "firestore"]);
  const failure = await logged("failure", () => call(R.files, "POST", { email: fx.ERIN, body: { failure: true, year: 2027, program: "BIDA", filename: "x.xlsx", source: "run", termId: "t1", runId: "r1", kind: "schedule.xlsx", reason: "the engine export failed" } }), 1);
  ok(failure.r);
  assert.deepEqual([failure.entry.type, failure.entry.target.file, failure.entry.details.reason], ["workspace.file_failed", "x.xlsx", "the engine export failed"]);
  const deleted = await logged("delete", () => call(R.file, "DELETE", { email: fx.ERIN, params: { id: filed.r.json.file.id }, path: "/api/files/x" }), 1);
  ok(deleted.r);
  assert.deepEqual([deleted.entry.type, deleted.entry.target.file, deleted.entry.details.fileId], ["workspace.file_deleted", "notes.csv", filed.r.json.file.id]);
  assert.equal(env.db.read(`archives/${filed.r.json.file.id}`).deleted, true);
  assertChainOk(env);
});

// ---------- the same transaction ----------
test("the entry is in the SAME transaction: a failed business write appends nothing; a failed append (the head) writes nothing", async () => {
  fresh();
  // 1. the version doc's write fails: no entry, no version, the run's head untouched
  let restore = failWrites(env, (p) => p.includes("/versions/"));
  let before = snapshot(env);
  let r = await lock("lock", "x00000001", "95-703");
  restore();
  assert.equal(r.status, 503, r.text);
  assert.equal(r.json.error, QUOTA_MESSAGE);
  assertUnchanged(before, env, "a failed version write");
  assert.equal(seqOf(env), 0);
  // 2. the chain's head write fails: the version is not written either (nothing is)
  restore = failWrites(env, (p) => p === HEAD_DOC);
  before = snapshot(env);
  r = await lock("lock", "x00000001", "95-703");
  restore();
  assert.equal(r.status, 503, r.text);
  assertUnchanged(before, env, "a failed head write");
  assert.equal(env.db.read("terms/t1/runs/r1").headVersionId, "v1");
  // 3. a staff add: a failed row write leaves no entry and no membership; a failed head write leaves no row
  restore = failWrites(env, (p) => p.startsWith("access/"));
  before = snapshot(env);
  r = await call(R.access, "POST", { email: fx.ERIN, body: { action: "add", email: PAT, role: "admin" } });
  restore();
  assert.equal(r.status, 403, "Erin is an admin: refused before any write"); // the matrix covers who may add
  env.seed(`access/${fx.ERIN}`, { ...env.db.read(`access/${fx.ERIN}`), role: "superadmin" });
  forgetNoAccess(fx.ERIN);
  restore = failWrites(env, (p) => p.startsWith("access/"));
  before = snapshot(env);
  r = await call(R.access, "POST", { email: fx.ERIN, body: { action: "add", email: PAT, role: "admin" } });
  restore();
  assert.equal(r.status, 503, r.text);
  assertUnchanged(before, env, "a failed row write");
  restore = failWrites(env, (p) => p === HEAD_DOC);
  before = snapshot(env);
  r = await call(R.access, "POST", { email: fx.ERIN, body: { action: "add", email: PAT, role: "admin" } });
  restore();
  assert.equal(r.status, 503, r.text);
  assertUnchanged(before, env, "a failed head write on an add");
  assert.equal(env.db.read(`access/${PAT}`), undefined);
  // 4. a change request: a failed request write appends nothing
  restore = failWrites(env, (p) => p.includes("/change_requests/"));
  before = snapshot(env);
  r = await call(R.advRequests, "POST", { email: ANN, params: t1, body: { student: "x00000004", course: "95-891", to: "95-891 A", reason: "needs python" } });
  restore();
  assert.equal(r.status, 503, r.text);
  assertUnchanged(before, env, "a failed request write", (p) => p.startsWith("advisor_request_rate/")); // the hourly counter is charged first (round 5)
  assert.equal(seqOf(env), 0);
  // 5. a download: a failed head write means no bytes (503), no entry
  restore = failWrites(env, (p) => p === HEAD_DOC);
  r = await call(R.file, "GET", { email: fx.ERIN, params: { id: "fbida" }, path: "/api/files/fbida" });
  restore();
  assert.equal(r.status, 503, r.text);
  assert.equal(r.json.error, QUOTA_MESSAGE);
  assert.equal(seqOf(env), 0);
  // 6. a retried transaction (an aborted commit, another request's entry in between) keeps the chain contiguous and
  //    writes the version once
  env.db._abortOnce = async () => {
    ok(await call(R.audit, "POST", { email: fx.ERIN, params: t1, body: { action: "acknowledge", runId: "r1", versionId: "v1", item: "practice" } }), 201);
  };
  r = await lock("lock", "x00000001", "95-703");
  ok(r, 201);
  assert.deepEqual(typesOf(assertChainOk(env)), ["term.acknowledged", "schedule.lock"]);
  assert.equal(env.db.list("terms/t1/runs/r1/versions").length, 2);
  assert.equal(env.db.read("terms/t1/runs/r1").headVersionId, r.json.version.id);
  assert.equal(CHAIN_WRITE_FAILED, "The activity log couldn't be written, so nothing was changed.");
});

// ---------- §2.3: the pending recipient's row ----------
test("while a transfer is pending, every path that would edit, downgrade, expire or re-scope the recipient's row answers 409 or refuses; a workspace membership stays removable", async () => {
  fresh();
  const effectiveAt = Timestamp.fromMillis(Date.now() + 20 * 3_600_000);
  env.seed(`access/${PAT}`, { role: "admin", name: "Pat", addedBy: fx.SUPER, addedAt: fx.past(10), updatedBy: fx.SUPER, updatedAt: fx.past(10) });
  env.seed(`workspaces/ws1/members/${PAT}`, { role: "admin", invitedBy: fx.ERIN, createdAt: fx.past(5) });
  env.seed(`users/${PAT}`, { personalWorkspaceId: null, workspaceIds: ["ws1"], createdAt: fx.past(5), updatedAt: fx.past(5) });
  env.seed("system/owner", fx.ownerDoc(fx.SUPER, { gen: 2, transferId: "tr1", pendingEffectiveAt: effectiveAt, pendingTo: { email: PAT, uid: `uid-${PAT}` } }));
  env.seed("system/owner_transfer", { id: "tr1", status: "pending", from: { email: fx.SUPER, uid: `uid-${fx.SUPER}` }, to: { email: PAT, uid: `uid-${PAT}` }, ownerGen: 2, alsoRemove: [], initiatedAt: Timestamp.now(), effectiveAt, completedAt: null, cancelledAt: null, cancelledBy: null });
  const row = JSON.stringify(env.db.read(`access/${PAT}`));
  const refused = async (what, fn, status, pattern) => {
    const before = snapshot(env);
    const r = await fn();
    assert.equal(r.status, status, `${what}: ${r.status} ${r.text.slice(0, 160)}`);
    if (pattern) assert.match(r.json.error, pattern, what);
    assertUnchanged(before, env, what, (p) => p.startsWith("audit_chain/") || p === HEAD_DOC || p.startsWith("audit_signin/"));
  };
  // the Access page (the owner included): update, downgrade, download off, remove
  for (const body of [
    { action: "update", email: PAT, role: "admin", name: "P" },
    { action: "update", email: PAT, role: "viewer" },
    { action: "update", email: PAT, download: false },
    { action: "remove", email: PAT },
  ]) {
    await refused(`access ${body.action} ${body.role ?? body.download}`, () => call(R.access, "POST", { email: fx.SUPER, body }), 409, new RegExp(pendingRecipientMessage(PAT).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  // Access › Advisors: the recipient's row is staff, so add is refused and the other actions find no advisor
  await refused("advisor add", () => call(R.advisors, "POST", { email: fx.ERIN, body: { action: "add", email: PAT, programs: ["BIDA"], terms: ["t1"], newestTermOnly: false, expiresYmd: futureYmd() } }), 400, /already has staff access/);
  await refused("advisor extend", () => call(R.advisors, "POST", { email: fx.ERIN, body: { action: "extend", email: PAT, programs: ["MAM"] } }), 404);
  await refused("advisor permissions", () => call(R.advisors, "POST", { email: fx.ERIN, body: { action: "permissions", email: PAT, access: "read" } }), 404);
  await refused("advisor remove", () => call(R.advisors, "POST", { email: fx.ERIN, body: { action: "remove", email: PAT } }), 404);
  assert.equal(JSON.stringify(env.db.read(`access/${PAT}`)), row, "the row is byte for byte what it was");
  // the recipient's own requests still work (an admin), and a workspace membership is not the access row
  ok(await call(R.terms, "GET", { email: PAT }));
  ok(await call(R.members, "POST", { email: fx.ERIN, params: { workspaceId: "ws1" }, body: { action: "remove", email: PAT } }));
  assert.equal(env.db.read(`workspaces/ws1/members/${PAT}`), undefined);
  assert.equal(JSON.stringify(env.db.read(`access/${PAT}`)), row);
});

// ---------- §12 item 6 ----------
test("§12 item 6: a staff member added on the Access page joins the adder's workspace, so remove → re-add shows the adder's terms again", async () => {
  fresh();
  // Erin is the super admin who owns ws1 (its live terms: Fall 2027, Fall 2026 and the final Spring 2026)
  env.seed(`access/${fx.ERIN}`, { ...env.db.read(`access/${fx.ERIN}`), role: "superadmin" });
  const WS1_TERMS = ["Fall 2026", "Fall 2027", "Spring 2026"];
  const termsOf = async (email) => {
    const r = await call(R.terms, "GET", { email });
    return r.status === 200 ? r.json.terms.map((t) => t.name).sort() : r.status;
  };
  const add = await call(R.access, "POST", { email: fx.ERIN, body: { action: "add", email: PAT, role: "admin" } });
  ok(add, 201);
  assert.equal(add.json.workspaceNote, `${PAT} joined erin's workspace (admin), so they see its terms.`);
  assert.deepEqual(await termsOf(PAT), WS1_TERMS);
  const me = await call(R.me, "GET", { email: PAT });
  assert.deepEqual([me.json.currentWorkspaceId, me.json.workspaces.map((w) => [w.id, w.role])], ["ws1", [["ws1", "admin"]]]);
  assert.equal(env.db.list("workspaces").length, 1, "no empty personal workspace on top of the one joined");
  // removed: no row, no membership, no terms
  ok(await call(R.access, "POST", { email: fx.ERIN, body: { action: "remove", email: PAT } }));
  forgetNoAccess(PAT);
  assert.equal(await termsOf(PAT), 403);
  assert.equal(env.db.read(`workspaces/ws1/members/${PAT}`), undefined);
  // re-added: the membership is back (the live finding: it used to come back to "No terms yet")
  const again = await call(R.access, "POST", { email: fx.ERIN, body: { action: "add", email: PAT, role: "admin" } });
  ok(again, 201);
  forgetNoAccess(PAT);
  assert.deepEqual(await termsOf(PAT), WS1_TERMS);
  assert.equal(env.db.read(`workspaces/ws1/members/${PAT}`).role, "admin");
  assert.deepEqual(env.db.read(`users/${PAT}`).workspaceIds, ["ws1"]);
  const types = typesOf(chain(env)).filter((t) => t.startsWith("access.") || t.startsWith("workspace."));
  assert.deepEqual(types, ["access.added", "workspace.member_added", "access.removed", "workspace.member_removed", "access.added", "workspace.member_added"]);
  // a read-only viewer joins as an editor member (read-only lives on the row, R5-13) and gets no personal workspace (R5-15)
  ok(await call(R.access, "POST", { email: fx.ERIN, body: { action: "add", email: "vera@school.edu", role: "viewer" } }), 201);
  assert.deepEqual(await termsOf("vera@school.edu"), WS1_TERMS);
  assert.equal(env.db.read("workspaces/ws1/members/vera@school.edu").role, "editor");
  assert.equal((await call(R.me, "GET", { email: "vera@school.edu" })).json.canEdit, false);
  assert.equal(env.db.list("workspaces").length, 1);
  // an editor already in the workspace (invited before) keeps their membership: the note says so
  ok(await call(R.access, "POST", { email: fx.ERIN, body: { action: "remove", email: "vera@school.edu" } }));
  env.seed("workspaces/ws1/members/vera@school.edu", { role: "admin", invitedBy: fx.ERIN, createdAt: fx.past(1) });
  env.seed("users/vera@school.edu", { personalWorkspaceId: null, workspaceIds: ["ws1"], createdAt: fx.past(1), updatedAt: fx.past(1) });
  const kept = await call(R.access, "POST", { email: fx.ERIN, body: { action: "add", email: "vera@school.edu", role: "editor" } });
  ok(kept, 201);
  assert.equal(kept.json.workspaceNote, `vera@school.edu is already in erin's workspace.`);
  assert.equal(env.db.read("workspaces/ws1/members/vera@school.edu").role, "admin", "never downgraded");
  // the App owner adds someone: they join the owner's own workspace (created on the owner's first visit)
  const byOwner = await call(R.access, "POST", { email: fx.SUPER, body: { action: "add", email: "newadv@school.edu", role: "editor" } });
  ok(byOwner, 201);
  assert.match(byOwner.json.workspaceNote, /joined owner's workspace \(can edit\)/);
  const ownerWs = env.db.list("workspaces").find((w) => w.ownerEmail === fx.SUPER);
  assert.equal(env.db.read(`workspaces/${ownerWs.id}/members/newadv@school.edu`).role, "editor");
  // the wording when the adder has no workspace (not reachable through the routes: every staff adder gets one)
  assert.equal(joinedWorkspaceNote(PAT, null, "none"), `${PAT} wasn't added to a workspace, because you don't have one yet. Once you do, add them from its Members list.`);
  assertChainOk(env);
});

// ---------- the measured table ----------
test("measured: reads and writes per request (printed for the report)", () => {
  const rows = measured.map((m) => `${m.label.padEnd(44)} reads ${String(m.reads).padStart(3)}  writes ${String(m.writes).padStart(3)}  chain entries ${m.entries}`);
  console.log(`chain wiring, per request (in-memory counters; each entry is 1 read of the head + 1 entry write + 1 head write):\n${rows.join("\n")}`);
  for (const m of measured) {
    assert.ok(m.entries >= 1, `${m.label}: an entry`);
    assert.ok(m.writes >= 2 * m.entries, `${m.label}: ${m.writes} writes for ${m.entries} entries`);
  }
  assert.ok(measured.length >= 9, "the table covers the brief's list");
});

// ---------- round 8: an Ask plan applied from the drawer and undone later ----------
test("schedule.batch with the plan for an Ask apply; schedule.ask_undone with revertOf for the undo later", async () => {
  fresh();
  const ask = await route("assistant/ask");
  const asked = await call(ask, "POST", { email: fx.ED, body: { request: "move every student in 95-703 B to a different section", termId: "t1", runId: "r1", versionId: "v1" } });
  ok(asked);
  const plan = asked.json.plan;
  assert.ok(plan.rows.length >= 1);
  const request = "move every student in 95-703 B to a different section";
  const applied = await logged(
    "ask plan apply",
    () =>
      call(R.versions, "POST", {
        email: fx.ED,
        params: r1,
        body: { kind: "batch", baseVersionId: plan.baseVersionId, reason: `Ask: ${request}`, actions: plan.rows.flatMap((x) => x.actions), via: "ask", plan: { id: plan.id, request, intents: plan.intents } },
      }),
    1,
  );
  ok(applied.r, 201);
  assert.equal(applied.entry.type, "schedule.batch");
  assert.deepEqual([applied.entry.details.via, applied.entry.details.kind, applied.entry.details.plan], ["ask", "batch", { id: plan.id, request }]);
  assert.deepEqual(applied.entry.actor, actorFor(fx.ED, "editor"));
  // someone else's change in between, then the undo later: one entry, the Ask undo type, naming the version it undid
  const later = await logged("a lock by hand", () => call(R.versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "lock", baseVersionId: headOf(), reason: "keep", change: { student: "x00000001", course: "95-703" } } }), 1);
  ok(later.r, 201);
  const undone = await logged("ask undo later", () => call(R.staffRevert, "POST", { email: fx.ERIN, params: t1, body: { versionId: applied.r.json.version.id } }), 1);
  ok(undone.r, 201);
  assert.equal(undone.entry.type, "schedule.ask_undone");
  assert.deepEqual([undone.entry.details.via, undone.entry.details.kind, undone.entry.details.revertOf, undone.entry.details.changes.length], ["ask", "batch", applied.r.json.version.id, plan.rows.length]);
  assert.equal(undone.r.json.reverted, plan.rows.length);
});

// round 7 (review of PR 170): the app's pages cut an Ask apply's reason (300 or 500 UTF-16 units) and its cited rows
// (200) by unit, which can leave the first half of an emoji at the end. Such a text is kept up to the emoji (store.ts
// wellCut), so the change still saves and its record holds no half of a character; any other lone half is refused in
// words before anything is read or written (tests/live-emulator.test.mjs, on the emulator, where one was a raw 500).
test("round 7: a reason and a cited row that end in the first half of an emoji (the page's own cut) are kept up to it; one with a lone half inside is refused in words and nothing is logged", async () => {
  fresh();
  const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  const words = (n) => `${"w".repeat(n - 1)}😀`.slice(0, n); // n units: the emoji cut after its first half
  // an advisor's Ask apply: `From Ask: ${q}` cut at 500, the cited row cut at 200
  const reason = words(500);
  const cited = words(200);
  assert.ok(LONE.test(reason) && LONE.test(cited));
  const edit = await logged("advisor ask apply", () => call(R.advChanges, "POST", { email: EDIE, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason, baseVersionId: "v1", via: "ask", citations: [cited] } }), 1);
  ok(edit.r, 201);
  const version = env.db.read(`terms/t1/runs/r1/versions/${edit.r.json.versionId}`);
  assert.ok(version.reason.endsWith("w".repeat(20)) && !LONE.test(version.reason) && !version.reason.includes("�"), version.reason.slice(-30));
  assert.deepEqual(edit.entry.details.citations, ["w".repeat(199)]);
  // a hand batch's reason the same way (Review's room fix, its own words)
  const batch = await logged("hand batch", () => call(R.versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "batch", baseVersionId: headOf(), reason: words(300), actions: [{ kind: "lock", andrewId: "x00000001", course: "95-703" }] } }), 1);
  ok(batch.r, 201);
  assert.equal(env.db.read(`terms/t1/runs/r1/versions/${batch.r.json.version.id}`).reason, "w".repeat(299));
  // a lone half anywhere else: refused in words, nothing logged
  const since = seqOf(env);
  for (const body of [
    { student: "x00000003", course: "95-703", to: "95-703 B", reason: `af\ud800ter`, baseVersionId: headOf() },
    { student: "x00000003", course: "95-703", to: "95-703 B", reason: "after", baseVersionId: headOf(), via: "ask", citations: [`c\udc00${cited}`] },
  ]) {
    const r = await call(R.advChanges, "POST", { email: EDIE, params: t1, body });
    assert.deepEqual([r.status, r.json?.error], [400, "This request holds half of a character (part of an emoji), so nothing was saved."]);
  }
  assert.equal(seqOf(env), since, "nothing logged");
  assertChainOk(env);
});
