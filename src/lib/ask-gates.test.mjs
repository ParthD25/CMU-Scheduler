// node --test src/lib/ask-gates.test.mjs — 2026-11-05, the AI-layer audit (Parth's architecture intent): the
// deterministic engine does the bulk work and Ask only verifies and makes small legal tweaks inside the same
// guardrails, so EVERY change Ask can make must pass the SAME server gates as a hand edit, at the server, whatever
// the model said. Through the REAL route handlers on the in-memory Firestore (test-firestore.mjs), this file proves:
//   (a) a new Monday-to-Thursday clash is refused (store.ts createVersion newConflicts; advisor-scope checkChangeRequest);
//   (b) a seat past min(room seats, section max) is refused unless the person confirmed THAT section's key (policy G;
//       2026-11-05: a blanket `confirmOverCapacity: true` confirms nothing, on an Ask Apply, a hand-posted edit body and
//       the Ask undo alike);
//   (c) a requirement added back through Ask names a course the term knows (sections or a program's core), a student
//       of the run, and is recorded on the version and in the audit;
//   (d) nothing Ask does skips the role and term checks: a viewer, a final term, an advisor on the staff routes;
//   and the model side: a plan JSON that names a section that doesn't exist, a student outside the term, a Friday
//   overlap "fix" or a move into a clash expands to NOTHING (the server re-derives, never trusts), and an Apply that
//   posts those actions anyway is refused as not the plan's rows (ASK_PLAN_MISMATCH) or by the gates themselves.
// Synthetic ids and programs only (advisor-fixture.mjs). No model key: every plan comes from the rules.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const P = await import("./ask-plan.ts");
const { notASection } = await import("./advisor-scope.ts");
const { confirmedKeysOf } = await import("./capacity.ts");
const { STAFF_READ_ONLY_ASK, finalNoProposals } = await import("./ask-auto.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  ask: await route("assistant/ask"),
  versions: await route("terms/[termId]/runs/[runId]/versions"),
  revert: await route("terms/[termId]/changes/revert"),
  rooms: await route("terms/[termId]/rooms"),
  requests: await route("terms/[termId]/requests"),
  advisorChanges: await route("advisor/terms/[termId]/changes"),
  advisorRequests: await route("advisor/terms/[termId]/requests"),
};

const EDIE = "edie@school.edu"; // a BIDA advisor with Can edit (Ask Auto's Apply goes through her edit route)
const VERA = "vera@school.edu"; // a read-only staff viewer
const t1 = { termId: "t1" };
const r1 = { termId: "t1", runId: "r1" };
const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));
const ungz = (b) => JSON.parse(gunzipSync(b).toString());

let env;
/** The fixture world: 95-703 A (MW 9:00, 3 / 3), B (MW 13:00, 3 / 3), C (TR 9:00, 0 / 1, clashes with 95-891 A),
 *  95-891 A (TR 9:00, 2 / 10), 93-801 A (Friday 9:00–12:00). `dataset` may change the files before they are stored. */
function fresh(dataset = (ds) => ds) {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed(`access/${EDIE}`, fx.advisorDoc(["BIDA"], { access: "edit", download: true, name: "Edie Advisor" }));
  env.seed(`access/${VERA}`, { role: "viewer", name: "Vera Viewer", addedBy: fx.SUPER, addedAt: fx.past(100), updatedBy: fx.SUPER, updatedAt: fx.past(100) });
  env.seed(`workspaces/ws1/members/${VERA}`, { role: "editor", invitedBy: fx.ERIN, createdAt: fx.past(100) });
  env.seed(`users/${VERA}`, { personalWorkspaceId: null, workspaceIds: ["ws1"], createdAt: fx.past(100), updatedAt: fx.past(100) });
  const ds = dataset(fx.dataset());
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds) });
  for (const e of [fx.ERIN, fx.ED, fx.SUPER, EDIE, VERA]) forgetNoAccess(e);
  return ds;
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
const head = () => env.db.read("terms/t1/runs/r1").headVersionId;
const versionDoc = (id) => env.db.read(`terms/t1/runs/r1/versions/${id}`);
const rowsOf = (id) => ungz(versionDoc(id).assignments);
const unplacedOf = (id) => ungz(versionDoc(id).unplaced);
const versionCount = () => env.db.list("terms/t1/runs/r1/versions").length;
const auditActions = () => env.db.list("terms/t1/audit").map((e) => e.action);

/** The staff Ask on the head version, as `email`. */
async function ask(request, email = fx.ERIN) {
  const r = await call(R.ask, "POST", { email, body: { request, termId: "t1", runId: "r1", versionId: head() } });
  assert.equal(r.status, 200, `${request}: ${r.text}`);
  return r.json;
}
/** The drawer's Apply (AskBox.tsx): the plan's rows as one batch, via Ask, with the plan it applied. */
const applyBody = (plan, request, rows = plan.rows, extra = {}) => ({
  kind: "batch",
  baseVersionId: plan.baseVersionId,
  reason: `Ask: ${request}`,
  actions: rows.flatMap((r) => r.actions),
  via: "ask",
  plan: { id: plan.id, request, intents: plan.intents },
  ...extra,
});
const post = (body, email = fx.ERIN) => call(R.versions, "POST", { email, params: r1, body });
/** A move by hand (Review's move panel): the one pair changes, everything else as the head has it. */
async function moveByHand(student, course, to, extra = {}, email = fx.ERIN) {
  const h = head();
  const assignments = rowsOf(h).map((a) => (a[0] === student && a[1] === course ? [a[0], a[1], to, a[3]] : a));
  return post({ kind: "move", baseVersionId: h, reason: "moved by hand", assignments, unplaced: unplacedOf(h), summary: fx.SUMMARY, change: { student, course }, ...extra }, email);
}
/** The Ask route's own expansion of intents on the head (what the server re-derives on Apply). */
const expand = (ds, intents, base = head()) => P.expandAskIntents(intents, ds, rowsOf(base), unplacedOf(base), ds.students, base);

// ---------- (b) policy G: the confirmation is by key, never a blanket flag ----------
test("an Ask plan over the max: `confirmOverCapacity: true` confirms nothing; the key the refusal named saves, and the version and audit record it", async () => {
  fresh();
  const request = "put x00000004 in 95-703 A even if it's full"; // A is 3 / 3; x00000004 sits in B
  const { plan } = await ask(request);
  assert.deepEqual(plan.rows.map((r) => [r.kind, r.student, r.from, r.to, r.overCapacity, r.red]), [["override", "x00000004", "95-703 B", "95-703 A", true, true]]);
  // no flag: the refusal names the key (code over_capacity, pushed), as withOverCapacityConfirm expects
  const plain = await post(applyBody(plan, request));
  assert.equal(plain.status, 400, plain.text);
  assert.deepEqual([plain.json.code, plain.json.pushed], ["over_capacity", ["95-703 A"]]);
  assert.match(plain.json.error, /^This change would put 95-703 A \(4 \/ 3\) over the section max\. Confirm that you want to go over the max\.$/);
  // the blanket flag an older client or a hand-posted body could send: refused the same way, nothing written
  const blanket = await post(applyBody(plan, request, plan.rows, { confirmOverCapacity: true }));
  assert.equal(blanket.status, 400, blanket.text);
  assert.deepEqual([blanket.json.code, blanket.json.pushed], ["over_capacity", ["95-703 A"]]);
  // another section's key confirms nothing either
  const other = await post(applyBody(plan, request, plan.rows, { confirmOverCapacity: ["95-703 B"] }));
  assert.equal(other.status, 400, other.text);
  assert.deepEqual(other.json.pushed, ["95-703 A"]);
  assert.equal(versionCount(), 1, "nothing written");
  assert.equal(head(), "v1");
  // exactly the key named: saved, recorded as an override, the confirmation in the audit meta
  const ok = await post(applyBody(plan, request, plan.rows, { confirmOverCapacity: plain.json.pushed }));
  assert.equal(ok.status, 201, ok.text);
  assert.deepEqual(ok.json.version.changes.map((c) => [c.kind, c.student, c.course, c.from, c.to]), [["override", "x00000004", "95-703", "95-703 B", "95-703 A"]]);
  assert.deepEqual([ok.json.version.via, ok.json.version.plan.id], ["ask", plan.id]);
  assert.equal(rowsOf(head()).filter((a) => a[2] === "95-703 A").length, 4);
  const applied = env.db.list("terms/t1/audit").find((e) => e.action === "ask_change_applied");
  assert.deepEqual(applied.meta.overCapacityConfirmed, ["95-703 A 4/3"]);
  assert.ok(auditActions().includes("override"), "the row's own audit event keeps its kind");
});

test("a hand-posted move body with `confirmOverCapacity: true` is refused like the Ask Apply; the section's key saves it", async () => {
  fresh();
  // x00000003 (B) into A, full at 3 / 3
  const asked = await moveByHand("x00000003", "95-703", "95-703 A");
  assert.equal(asked.status, 400, asked.text);
  assert.deepEqual([asked.json.code, asked.json.pushed], ["over_capacity", ["95-703 A"]]);
  const blanket = await moveByHand("x00000003", "95-703", "95-703 A", { confirmOverCapacity: true });
  assert.equal(blanket.status, 400, blanket.text);
  assert.deepEqual(blanket.json, asked.json, "the same refusal, naming the key");
  for (const junk of ["95-703 A", 1, { "95-703 A": true }, [["95-703 A"]]]) {
    const r = await moveByHand("x00000003", "95-703", "95-703 A", { confirmOverCapacity: junk });
    assert.equal(r.status, 400, `${JSON.stringify(junk)}: ${r.text}`);
  }
  assert.equal(versionCount(), 1);
  const ok = await moveByHand("x00000003", "95-703", "95-703 A", { confirmOverCapacity: asked.json.pushed });
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.json.version.kind, "move");
});

test("confirmedKeysOf: a list of section keys confirms each of them; true, a string, a number, nested lists and long keys confirm nothing", () => {
  assert.deepEqual([...confirmedKeysOf(["95-703 A", "95-703 A", "90-801 A"])], ["95-703 A", "90-801 A"]);
  for (const v of [true, false, "95-703 A", 1, null, undefined, {}, [["95-703 A"]], [42], ["x".repeat(81)]]) {
    assert.equal(confirmedKeysOf(v).size, 0, JSON.stringify(v));
  }
  assert.equal(confirmedKeysOf(Array.from({ length: 1500 }, (_, i) => `k${i}`)).size, 1000, "bounded");
});

// ---------- the model side: a plan JSON is re-derived on the server, never trusted ----------
test("adversarial intents expand to nothing on the server: a section that doesn't exist, a student outside the term, a Friday-overlap 'fix', a move or an override into a Mon–Thu clash, a course the term doesn't know", async () => {
  const ds = fresh((d) => {
    // 95-703 D meets Friday 9:00–10:20: an overlap with 93-801 A (Friday 9:00–12:00) is allowed, never a conflict
    d.sections.push({ course: "95-703", section: "D", title: "Database Management", units: 12, mini: "F", meetings: [{ days: "F", start: 540, end: 620 }], capacity: 5, enrolled: 0 });
    return d;
  });
  // x00000101 (MAM) moves into the Friday overlap by hand: allowed, no conflict counted
  const fri = await moveByHand("x00000101", "95-703", "95-703 D");
  assert.equal(fri.status, 201, fri.text);
  assert.equal(fri.json.version.summary.hardConflicts, 0);

  const cases = [
    // [what the model said, the one skip reason the server gives]
    [{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 Z" }, notASection("95-703 Z", "95-703")],
    [{ kind: "move", andrewId: "zz9", course: "95-703", to: "95-703 C" }, "zz9 isn't in this term"],
    [{ kind: "switch", andrewId: "zz9", course: "95-703", to: "95-891 A" }, "zz9 isn't in this term"],
    [{ kind: "fix_conflicts", andrewId: "x00000101" }, "x00000101 has no time conflict in this schedule"],
    [{ kind: "fix_conflicts", program: "MAM" }, "no time conflicts in MAM in this schedule"],
    [{ kind: "move", andrewId: "x00000001", course: "95-703", to: "95-703 C" }, "95-703 C clashes with 95-891 A in this student's week."],
    [{ kind: "override_capacity", andrewId: "x00000001", course: "95-703", to: "95-703 C" }, "95-703 C clashes with 95-891 A in this student's week"],
    [{ kind: "place", andrewId: "x00000003", course: "95-891", to: "95-891 A" }, null], // the one legal tweak: x00000003's unplaced 95-891 into A (TR 9:00; B is MW 13:00)
    [{ kind: "add_requirement", andrewId: "x00000001", course: "99-999", to: null }, "99-999 is not a course this term"],
    [{ kind: "add_requirement", andrewId: "zz9", course: "95-703", to: null }, "zz9 isn't in this term"],
    [{ kind: "move_group", select: { course: "95-703", program: "NOPE" }, to: "95-703 C" }, "NOPE isn't a program this term"],
  ];
  for (const [intent, reason] of cases) {
    const intents = P.parseAskIntents([intent]);
    assert.ok(intents, `${JSON.stringify(intent)} is a well-formed intent (the shape alone never protects)`);
    const plan = expand(ds, intents);
    if (reason === null) {
      assert.equal(plan.rows.length, 1, JSON.stringify(intent));
      continue;
    }
    assert.deepEqual(plan.rows, [], JSON.stringify(intent));
    assert.deepEqual(plan.skipped.map((s) => s.reason), [reason], JSON.stringify(intent));
  }
});

test("an Apply that posts what the model wanted anyway is refused: not the plan's rows (ASK_PLAN_MISMATCH), a forged plan id, or the gates themselves on a plain batch", async () => {
  const ds = fresh();
  const before = versionCount();
  // the plan the server would make from the intent is empty; the actions claim its id
  const wanted = [{ kind: "move", andrewId: "x00000001", course: "95-703", to: "95-703 C" }];
  const plan = expand(ds, wanted);
  assert.deepEqual(plan.rows, []);
  const forged = await post({ kind: "batch", baseVersionId: "v1", reason: "Ask: x", actions: wanted, via: "ask", plan: { id: plan.id, request: "x", intents: wanted } });
  assert.equal(forged.status, 400, forged.text);
  assert.equal(forged.json.error, P.ASK_PLAN_MISMATCH);
  // a plan id that is well-formed but not what the intents give on this version
  const fake = await post({ kind: "batch", baseVersionId: "v1", reason: "Ask: x", actions: wanted, via: "ask", plan: { id: "0123456789abcdef", request: "x", intents: wanted } });
  assert.equal(fake.status, 400, fake.text);
  assert.equal(fake.json.error, P.ASK_PLAN_MISMATCH);
  // a section that doesn't exist, a student outside the term: the plan is empty, so any action mismatches
  for (const [intent, action] of [
    [{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 Z" }, { kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 Z" }],
    [{ kind: "move", andrewId: "zz9", course: "95-703", to: "95-703 C" }, { kind: "move", andrewId: "zz9", course: "95-703", to: "95-703 C" }],
  ]) {
    const p = expand(ds, [intent]);
    const r = await post({ kind: "batch", baseVersionId: "v1", reason: "Ask: x", actions: [action], via: "ask", plan: { id: p.id, request: "x", intents: [intent] } });
    assert.equal(r.status, 400, r.text);
    assert.equal(r.json.error, P.ASK_PLAN_MISMATCH);
  }
  // a plan with one legal row whose Apply adds a row the model "wanted": mismatch too (rows may be unticked, never added)
  const legal = expand(ds, [{ kind: "place", andrewId: "x00000003", course: "95-891", to: "95-891 A" }]);
  assert.equal(legal.rows.length, 1);
  const padded = await post({ kind: "batch", baseVersionId: "v1", reason: "Ask: x", actions: [...legal.rows.flatMap((r) => r.actions), ...wanted], via: "ask", plan: { id: legal.id, request: "x", intents: legal.intents } });
  assert.equal(padded.status, 400, padded.text);
  assert.equal(padded.json.error, P.ASK_PLAN_MISMATCH);
  // without `via: "ask"` the same actions are a plain batch: the gates refuse them on their own terms
  const clash = await post({ kind: "batch", baseVersionId: "v1", reason: "by hand", actions: wanted });
  assert.equal(clash.status, 400, clash.text);
  assert.match(clash.json.error, /would create 1 time conflict: x00000001: 95-703 C and 95-891 A meet at the same time Monday to Thursday/);
  assert.match(clash.json.error, /Sections of 95-703 that fit this student's week/, "the real alternates, never Save anyway");
  assert.doesNotMatch(clash.json.error, /Save anyway/);
  const ghost = await post({ kind: "batch", baseVersionId: "v1", reason: "by hand", actions: [{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 Z" }] });
  assert.equal(ghost.status, 400, ghost.text);
  assert.equal(ghost.json.error, "Section 95-703 Z is not in this term.");
  const stranger = await post({ kind: "batch", baseVersionId: "v1", reason: "by hand", actions: [{ kind: "move", andrewId: "zz9", course: "95-703", to: "95-703 C" }] });
  assert.equal(stranger.status, 400, stranger.text);
  assert.equal(stranger.json.error, "Student zz9 is not in this term.");
  const overCap = await post({ kind: "batch", baseVersionId: "v1", reason: "by hand", actions: [{ kind: "override", andrewId: "x00000003", course: "95-703", to: "95-703 A" }] });
  assert.equal(overCap.status, 400, overCap.text);
  assert.deepEqual([overCap.json.code, overCap.json.pushed], ["over_capacity", ["95-703 A"]]);
  assert.equal(versionCount(), before, "nothing written by any of them");
  assert.equal(env.db.list("terms/t1/audit").length, 0, "no audit event for a refused save");
});

// ---------- (c) a requirement added back or dropped through Ask ----------
test("add back: only a course the term knows (sections or a program's core) for a student of the run; recorded on the version and audited; a drop needs the pair", async () => {
  const ds = fresh((d) => {
    d.programs[0].coreCourses.push("95-999"); // a BIDA core with no sections this term
    return d;
  });
  // the typed form through Ask: the plan's row, then its Apply, recorded as an "add"
  const request = "add 95-999 for x00000001";
  const { plan } = await ask(request);
  assert.deepEqual(plan.rows.map((r) => [r.kind, r.student, r.course, r.to]), [["add", "x00000001", "95-999", null]]);
  const ok = await post(applyBody(plan, request));
  assert.equal(ok.status, 201, ok.text);
  assert.deepEqual(ok.json.version.changes, [{ kind: "add", student: "x00000001", course: "95-999", from: null, to: null }]);
  assert.deepEqual(unplacedOf(head()).find((u) => u[0] === "x00000001" && u[1] === "95-999"), ["x00000001", "95-999", P.ADDED_FROM_ASK]);
  assert.ok(auditActions().includes("ask_change_applied"));
  assert.ok(auditActions().includes("add"), "the row's own audit event");
  // the same intent for a course no program lists and no section carries: nothing to apply
  const unknown = expand(ds, [{ kind: "add_requirement", andrewId: "x00000001", course: "99-999", to: null }]);
  assert.deepEqual(unknown.skipped.map((s) => s.reason), ["99-999 is not a course this term"]);
  // a hand-posted batch can't store a row for a made-up course either (the gap this audit closed)
  const junk = await post({ kind: "batch", baseVersionId: head(), reason: "by hand", actions: [{ kind: "add", andrewId: "x00000002", course: "99-999" }] });
  assert.equal(junk.status, 400, junk.text);
  assert.equal(junk.json.error, "Course 99-999 is not in this term.");
  const core = await post({ kind: "batch", baseVersionId: head(), reason: "by hand", actions: [{ kind: "add", andrewId: "x00000002", course: "95-999" }] });
  assert.equal(core.status, 201, core.text);
  // a drop needs the (student, course) pair in the plan: a stranger or a course not in the plan is refused
  const noPair = await post({ kind: "batch", baseVersionId: head(), reason: "by hand", actions: [{ kind: "drop", andrewId: "x00000001", course: "93-801" }] });
  assert.equal(noPair.status, 400, noPair.text);
  assert.equal(noPair.json.error, "x00000001 has no 93-801 request or placement to drop.");
  const stranger = await post({ kind: "batch", baseVersionId: head(), reason: "by hand", actions: [{ kind: "drop", andrewId: "zz9", course: "95-703" }] });
  assert.equal(stranger.status, 400, stranger.text);
  assert.equal(stranger.json.error, "Student zz9 is not in this term.");
});

// ---------- (d) role and term gates on every Ask write ----------
test("a read-only viewer gets no plan and no write: Ask, the Apply, the undo and a room edit all refuse", async () => {
  fresh();
  const r = await ask("move x00000003 95-703 to C", VERA);
  assert.deepEqual([r.answer, r.plan], [STAFF_READ_ONLY_ASK, null]);
  const { plan } = await ask("move x00000003 95-703 to C"); // Erin's plan, posted by the viewer
  assert.equal(plan.rows.length, 1);
  const apply = await post(applyBody(plan, "move x00000003 95-703 to C"), VERA);
  assert.equal(apply.status, 403, apply.text);
  const undo = await call(R.revert, "POST", { email: VERA, params: t1, body: { versionId: "v1" } });
  assert.equal(undo.status, 403, undo.text);
  const room = await call(R.rooms, "PATCH", { email: VERA, params: t1, body: { rooms: [{ room: "HBH 1006", seats: 40 }], via: "ask" } });
  assert.equal(room.status, 403, room.text);
  const editor = await call(R.rooms, "PATCH", { email: fx.ED, params: t1, body: { rooms: [{ room: "HBH 1006", seats: 40 }], via: "ask" } });
  assert.equal(editor.status, 403, "a room edit through Ask is an admin's, as on the Rooms page");
  assert.equal(versionCount(), 1);
  assert.equal(env.db.read("workspaces/ws1").roomCaps, undefined, "no room saved");
});

test("a final term: Ask proposes nothing and the Apply, the undo and a plain edit are refused at the server", async () => {
  fresh();
  const { plan } = await ask("move x00000003 95-703 to C"); // planned while open
  env.seed("terms/t1", { ...env.db.read("terms/t1"), status: "final", finalRunId: "r1" });
  const r = await ask("move x00000003 95-703 to C");
  assert.deepEqual([r.answer, r.plan], [finalNoProposals("final"), null]);
  const apply = await post(applyBody(plan, "move x00000003 95-703 to C"));
  assert.equal(apply.status, 409, apply.text);
  assert.equal(apply.json.error, "This term is final; it can't be changed.");
  const undo = await call(R.revert, "POST", { email: fx.ERIN, params: t1, body: { versionId: "v1" } });
  assert.equal(undo.status, 409, undo.text);
  assert.match(undo.json.error, /^This term is final\./);
  const byHand = await moveByHand("x00000003", "95-703", "95-703 C");
  assert.equal(byHand.status, 409, byHand.text);
  assert.equal(versionCount(), 1);
});

test("an advisor on the staff Ask routes is refused; her own Ask Auto Apply (the advisor edit route, via ask) meets the same clash, seat and scope gates", async () => {
  fresh();
  for (const [mod, method, params, body] of [
    [R.ask, "POST", {}, { request: "move x00000003 95-703 to C", termId: "t1" }],
    [R.versions, "POST", r1, { kind: "batch", baseVersionId: "v1", reason: "x", actions: [{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 C" }] }],
    [R.revert, "POST", t1, { versionId: "v1" }],
    [R.rooms, "PATCH", t1, { rooms: [{ room: "HBH 1006", seats: 40 }], via: "ask" }],
    [R.requests, "POST", t1, { id: "x", action: "approve" }],
  ]) {
    const r = await call(mod, method, { email: EDIE, params, body });
    assert.equal(r.status, 403, `${method} as an advisor: ${r.text}`);
  }
  const edit = (body) => call(R.advisorChanges, "POST", { email: EDIE, params: t1, body: { reason: "moves to the afternoon", baseVersionId: "v1", via: "ask", ...body } });
  const clash = await edit({ student: "x00000001", course: "95-703", to: "95-703 C" }); // TR 9:00 against 95-891 A
  assert.equal(clash.status, 409, clash.text);
  assert.equal(clash.json.error, "95-703 C clashes with 95-891 A in this student's week.");
  const full = await edit({ student: "x00000003", course: "95-703", to: "95-703 A" }); // 3 / 3
  assert.equal(full.status, 409, full.text);
  assert.equal(full.json.error, "95-703 A is full (3 / 3); a section can't go over its max.");
  const ghost = await edit({ student: "x00000003", course: "95-703", to: "95-703 Z" });
  assert.equal(ghost.status, 409, ghost.text);
  assert.equal(ghost.json.error, notASection("95-703 Z", "95-703"));
  const outside = await edit({ student: "x00000101", course: "95-703", to: "95-703 C" }); // a MAM student
  assert.equal(outside.status, 403, outside.text);
  assert.equal(versionCount(), 1, "nothing written");
  const ok = await edit({ student: "x00000003", course: "95-703", to: "95-703 C" }); // B (MW 13:00) → C (TR 9:00): x00000003's 95-891 is unplaced, so no clash
  assert.equal(ok.status, 201, ok.text);
  assert.equal(versionDoc(head()).via, "ask");
});

test("an approval re-checks on the head: a request that became a Mon–Thu clash since it was filed is refused, with the clash named", async () => {
  fresh();
  // the advisor asks for x00000003's 95-703 in C (TR 9:00); at that time x00000003 has no 95-891 placed
  const filed = await call(R.advisorRequests, "POST", { email: EDIE, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: "moves to the afternoon", runId: "r1", versionId: "v1" } });
  assert.equal(filed.status, 201, filed.text);
  // then x00000003's unplaced 95-891 is placed in A (TR 9:00) by hand
  const placed = await post({ kind: "batch", baseVersionId: "v1", reason: "by hand", actions: [{ kind: "place", andrewId: "x00000003", course: "95-891", to: "95-891 A" }] });
  assert.equal(placed.status, 201, placed.text);
  const count = versionCount();
  const approve = await call(R.requests, "POST", { email: fx.ERIN, params: t1, body: { id: filed.json.request.id, action: "approve" } });
  assert.equal(approve.status, 409, approve.text);
  assert.equal(approve.json.error, "Can't apply this request now: 95-703 C clashes with 95-891 A in this student's week.");
  assert.equal(versionCount(), count, "nothing written");
  assert.equal(env.db.read(`terms/t1/change_requests/${filed.json.request.id}`).status, "pending", "the request stays for a later decision");
});

test("2026-11-19: confirmedRoomsOf reads room labels up to 300 characters in their own field; confirmedKeysOf keeps its 80", async () => {
  const { confirmedRoomsOf } = await import("./capacity.ts");
  assert.deepEqual([...confirmedRoomsOf(["HBH 1206 · 95-796 D1 + 95-896 A", "HBH 1206 · 95-796 D1 + 95-896 A", "HBH 1202 · 90-777 A1"])], ["HBH 1206 · 95-796 D1 + 95-896 A", "HBH 1202 · 90-777 A1"]);
  assert.deepEqual([...confirmedRoomsOf(["k".repeat(300), "k".repeat(301)])], ["k".repeat(300)], "300 is read, 301 is dropped");
  for (const v of [true, "HBH 1202 · 90-777 A1", 1, null, undefined, {}, [["HBH 1202 · 90-777 A1"]], [true, 1, null]]) {
    assert.equal(confirmedRoomsOf(v).size, 0, JSON.stringify(v));
  }
  assert.equal(confirmedRoomsOf(Array.from({ length: 1500 }, (_, i) => `k${i}`)).size, 1000, "bounded");
  // the section-max reader is unchanged: a room label over 80 characters is not a section key
  assert.deepEqual([...confirmedKeysOf(["k".repeat(80), "k".repeat(81)])], ["k".repeat(80)]);
});
