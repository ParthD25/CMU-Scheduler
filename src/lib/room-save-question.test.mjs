// node --test src/lib/room-save-question.test.mjs: 2026-11-20 (build plan 8.2 and 10; the meeting of 2026-11-17).
// A person's own save that grows a room past its seats is ASKED (400 over_room with `pushed`); these paths stay HARD,
// with no question, whatever the body carries: an advisor's edit, an advisor's revert, an approval of a request, one
// Ask proposal. And the pieces that make the question a button: Ask's undo asks about a room and a max in turn, an
// "even if it's full" row into a full room is offered with the room on it, and Review's move panel works out the same
// room and key the server names. Through the REAL routes on the in-memory Firestore. Synthetic ids only.
//   95-703 A: MW 9:00, max 3, alone in HBH 1002 (3 seats). 95-703 B: MW 13:00, max 3. 95-703 C: TR 9:00, max 1.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const V = await import("./validator.ts");
const P = await import("./ask-plan.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  versions: await route("terms/[termId]/runs/[runId]/versions"),
  changes: await route("terms/[termId]/changes"),
  revert: await route("terms/[termId]/changes/revert"),
  requests: await route("terms/[termId]/requests"),
  advisorChanges: await route("advisor/terms/[termId]/changes"),
  advisorRevert: await route("advisor/terms/[termId]/changes/revert"),
  advisorRequests: await route("advisor/terms/[termId]/requests"),
};
const EDIE = "edie@school.edu"; // a BIDA advisor with Can edit
const t1 = { termId: "t1" };
const r1 = { termId: "t1", runId: "r1" };
const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));
const ungz = (b) => JSON.parse(gunzipSync(b).toString());
const KEY43 = "HBH 1002 · 95-703 A 4/3";
const Q43 = (close = "Save anyway?") => `HBH 1002 would have 4 students at the same moment and it has 3 seats, 1 over (95-703 A). ${close}`;
const HARD43 = (what) => `This ${what} would put more students in a room than it has seats at the same moment: HBH 1002 · 95-703 A, 4 / 3 seats (3 before). Pick another section, or ask the office for a larger room.`;

let env;
/** `rows`: v1's rows instead of the fixture's; `edit`: changes to the dataset before it is stored. */
function fresh({ rows = null, edit = () => {} } = {}) {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed(`access/${EDIE}`, fx.advisorDoc(["BIDA"], { access: "edit", download: true, name: "Edie Advisor" }));
  const ds = fx.dataset();
  const a = ds.sections.find((s) => s.course === "95-703" && s.section === "A");
  Object.assign(a, { capacity: 3, maxEnrollment: 3, room: "HBH 1002", roomCapacity: 3 });
  ds.recordsMax = true;
  edit(ds);
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds) });
  if (rows) env.seed("terms/t1/runs/r1/versions/v1", { ...env.db.read("terms/t1/runs/r1/versions/v1"), assignments: gz(rows) });
  for (const e of [fx.ERIN, fx.ED, fx.SUPER, EDIE]) forgetNoAccess(e);
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
const head = () => env.db.read("terms/t1/runs/r1").headVersionId;
const versionDoc = (id) => env.db.read(`terms/t1/runs/r1/versions/${id}`);
const rowsOf = (id) => ungz(versionDoc(id).assignments);
const unplacedOf = (id) => ungz(versionDoc(id).unplaced);
const dataset = () => ungz(env.db.read("terms/t1/datasets/ds1").blob);
const versionCount = () => env.db.list("terms/t1/runs/r1/versions").length;
const inA = (id = head()) => rowsOf(id).filter((r) => r[2] === "95-703 A").length;
const chainOf = (type) => env.db.list("audit_chain").map((d) => d.data ?? d).filter((e) => e.type === type).map((e) => e.details);
const post = (body, email = fx.ERIN) => call(R.versions, "POST", { email, params: r1, body });
/** Review's move panel: one pair moves to `to` on the head. */
const move = (student, to, extra = {}, course = "95-703") => {
  const h = head();
  return post({ kind: "move", baseVersionId: h, reason: "moved by hand", assignments: rowsOf(h).map((r) => (r[0] === student && r[1] === course ? [r[0], r[1], to, true] : r)), unplaced: unplacedOf(h), summary: fx.SUMMARY, change: { student, course }, ...extra });
};
/** v1 with a fourth student (x00000004) in 95-703 A's three seats, as the Master sheet may leave a room. */
const FOUR_IN_A = () => fx.assignments().map((r) => (r[0] === "x00000004" && r[1] === "95-703" ? [r[0], r[1], "95-703 A", false] : r));
/** A refusal, not a question: no `pushed`, nothing written. */
function assertHard(res, status, error, why) {
  assert.equal(res.status, status, `${why}: ${res.text}`);
  assert.equal(res.json.error, error, why);
  assert.equal("pushed" in res.json, false, `${why}: no pushed, so no page asks`);
}

test("an advisor's edit, an approval and a single Ask proposal into a full room are refused with no question, whatever they carry", async () => {
  fresh(); // 95-703 A: 3 / 3 in HBH 1002's three seats
  const full = "95-703 A is full (3 / 3); a section can't go over its max.";
  const carry = { confirmOverRoom: [KEY43], confirmOverCapacity: ["95-703 A"] };
  // an advisor's own edit (Can edit), by hand and from her Ask
  for (const via of [undefined, "ask"]) {
    const edit = await call(R.advisorChanges, "POST", { email: EDIE, params: t1, body: { reason: "wants the morning", baseVersionId: "v1", student: "x00000003", course: "95-703", to: "95-703 A", ...(via ? { via } : {}), ...carry } });
    assertHard(edit, 409, full, `an advisor's edit${via ? " via Ask" : ""}`);
  }
  // one Ask proposal applied on its own (staff)
  const one = await call(R.changes, "POST", { email: fx.ERIN, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 A", reason: "from Ask", baseVersionId: "v1", ...carry } });
  assertHard(one, 409, full, "one Ask proposal");
  assert.equal(versionCount(), 1, "nothing written");
  // an approval: the request was filed while the room had a seat, and the room filled before it was decided
  fresh({ rows: fx.assignments().map((r) => (r[0] === "x00000101" && r[1] === "95-703" ? [r[0], r[1], "95-703 B", false] : r)) }); // 2 / 3
  const filed = await call(R.advisorRequests, "POST", { email: EDIE, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 A", reason: "wants the morning", runId: "r1", versionId: "v1" } });
  assert.equal(filed.status, 201, filed.text);
  assert.equal((await move("x00000004", "95-703 A")).status, 201, "the last seat goes by hand");
  const count = versionCount();
  const approve = await call(R.requests, "POST", { email: fx.ERIN, params: t1, body: { id: filed.json.request.id, action: "approve", ...carry } });
  assertHard(approve, 409, `Can't apply this request now: ${full}`, "an approval");
  assert.equal(versionCount(), count, "nothing written");
  assert.equal(inA(), 3);
});

test("a single checked change that meets a full room at the commit is refused (over_room, no pushed); the same save by a person is asked", async () => {
  // the race the page check cannot see: the change was checked on a head with a seat, and the room is full at the
  // commit. store.ts createVersion with `roomsHard` (edits.ts actOpts) refuses; without it (Review) the save is asked.
  fresh();
  const { createVersion } = await import("./store.ts");
  const user = { uid: `uid-${fx.ERIN}`, email: fx.ERIN, role: "admin", advisor: null, advisorExpiredAt: null };
  const term = { id: "t1", ...env.db.read("terms/t1") };
  const body = { kind: "move", baseVersionId: "v1", reason: "approved", assignments: rowsOf("v1").map((r) => (r[0] === "x00000003" && r[1] === "95-703" ? [r[0], r[1], "95-703 A", true] : r)), unplaced: unplacedOf("v1"), summary: fx.SUMMARY, change: { student: "x00000003", course: "95-703" } };
  for (const extra of [{}, { confirmOverRoom: [KEY43] }, { confirmOverRoom: true, confirmOverCapacity: ["95-703 A"] }]) {
    await assert.rejects(
      createVersion(user, term, "r1", { ...body, ...extra }, { roomsHard: true, masterLocksByAct: true, requireHeadRun: true }),
      (e) => e.status === 400 && e.code === "over_room" && e.pushed === null && e.message === HARD43("change"),
      JSON.stringify(extra),
    );
  }
  assert.equal(versionCount(), 1, "nothing written");
  // a person's own save of the same rows: asked, then saved with the key
  await assert.rejects(createVersion(user, term, "r1", body), (e) => e.status === 400 && e.code === "over_room" && e.message === Q43() && JSON.stringify(e.pushed) === JSON.stringify([KEY43]));
  const saved = await createVersion(user, term, "r1", { ...body, confirmOverRoom: [KEY43] });
  assert.equal(saved.version.number, 2);
  assert.deepEqual(chainOf("schedule.move").map((d) => d.overRoomConfirmed), [[KEY43]]);
  // 2026-11-20 (room-keep.ts): the person's confirmed save marks the row, so a build keeps it past the room
  assert.deepEqual(versionDoc(head()).roomConfirmedAt, { "x00000003|95-703": "95-703 A" });
  // a single checked change confirms no room: it carries the mark of a row it leaves where it is, and marks nothing
  const unrelated = { kind: "move", baseVersionId: head(), reason: "approved", assignments: rowsOf(head()).map((r) => (r[0] === "x00000102" && r[1] === "95-703" ? [r[0], r[1], "95-703 C", true] : r)), unplaced: unplacedOf(head()), summary: fx.SUMMARY, change: { student: "x00000102", course: "95-703" } };
  await createVersion(user, term, "r1", unrelated, { roomsHard: true, masterLocksByAct: true, requireHeadRun: true });
  assert.deepEqual(versionDoc(head()).roomConfirmedAt, { "x00000003|95-703": "95-703 A" });
});

test("an advisor's revert of the head version that would refill a room is refused with no question; the office's own Undo of it is asked", async () => {
  fresh({ rows: FOUR_IN_A() }); // 4 in HBH 1002's three seats
  // the advisor moves her student out of the room (her own edit) ...
  const out = await call(R.advisorChanges, "POST", { email: EDIE, params: t1, body: { reason: "moves to the afternoon", baseVersionId: "v1", student: "x00000004", course: "95-703", to: "95-703 B" } });
  assert.equal(out.status, 201, out.text);
  const v2 = head();
  assert.equal(inA(), 3);
  // ... and reverts it: the undo of the head version would put the fourth student back in three seats
  for (const extra of [{}, { confirmOverRoom: [KEY43] }, { confirmOverRoom: true }]) {
    const back = await call(R.advisorRevert, "POST", { email: EDIE, params: t1, body: { versionId: v2, ...extra } });
    assert.equal(back.status, 400, back.text);
    assert.deepEqual(back.json, { error: HARD43("undo"), code: "over_room" }, `no pushed: ${JSON.stringify(extra)}`);
    assert.equal(head(), v2, "nothing written");
  }
  // the office's Undo last change on the same head is a person's own save: asked, then saved and recorded
  const undo = (extra = {}) => post({ kind: "undo", baseVersionId: v2, ...extra });
  const asked = await undo();
  assert.equal(asked.status, 400, asked.text);
  assert.deepEqual(asked.json, { error: Q43("Undo anyway?"), code: "over_room", pushed: [KEY43] });
  const yes = await undo({ confirmOverRoom: asked.json.pushed });
  assert.equal(yes.status, 201, yes.text);
  assert.equal(inA(), 4);
  assert.deepEqual(chainOf("schedule.undo").map((d) => d.overRoomConfirmed), [[KEY43]]);
  // 2026-11-20 (room-keep.ts): the row comes back unlocked, as v1 had it, so it is the build's to place again: no mark
  assert.deepEqual(rowsOf(head()).find((r) => r[0] === "x00000004" && r[1] === "95-703"), ["x00000004", "95-703", "95-703 A", false]);
  assert.equal(versionDoc(head()).roomConfirmedAt, undefined);
});

/** An Ask version written through the store, as Ask's Apply writes one (via "ask", a plan record). */
async function askApply(actions, request = "by Ask", confirms = {}) {
  const { createVersion } = await import("./store.ts");
  const user = { uid: `uid-${fx.ED}`, email: fx.ED, role: "editor", advisor: null, advisorExpiredAt: null };
  const term = { id: "t1", ...env.db.read("terms/t1") };
  return (await createVersion(user, term, "r1", { kind: "batch", baseVersionId: head(), reason: `Ask: ${request}`, actions, ...confirms }, { via: "ask", askPlan: { id: "0123456789abcdef", request, intents: [] } })).version;
}

test("Ask's undo asks about a room, then about a section's max, saves once both are named, and records both", async () => {
  // v1: 4 in HBH 1002's three seats (x00000001, x00000002, x00000101, x00000004) and 95-703 C (max 1) holding x00000102
  const rows = FOUR_IN_A().map((r) => (r[0] === "x00000102" && r[1] === "95-703" ? [r[0], r[1], "95-703 C", false] : r));
  fresh({ rows });
  // an Ask plan moves x00000004 out of the room and x00000102 out of C; then C is taken by hand
  const applied = await askApply([{ kind: "move", andrewId: "x00000004", course: "95-703", to: "95-703 B" }, { kind: "move", andrewId: "x00000102", course: "95-703", to: "95-703 B" }]);
  assert.equal((await move("x00000003", "95-703 C")).status, 201);
  const before = head();
  const undo = (extra = {}) => call(R.revert, "POST", { email: fx.ED, params: t1, body: { versionId: applied.id, ...extra } });
  // the room first: its own code, its own keys
  for (const extra of [{}, { confirmOverCapacity: ["95-703 A", "95-703 C"] }, { confirmOverRoom: true }, { confirmOverRoom: ["HBH 1002 · 95-703 A"] }]) {
    const room = await undo(extra);
    assert.equal(room.status, 400, room.text);
    assert.deepEqual(room.json, { error: Q43("Undo anyway?"), code: "over_room", pushed: [KEY43] }, JSON.stringify(extra));
  }
  // the room named: now the section past its max, as before (409 over_capacity with its keys)
  const max = await undo({ confirmOverRoom: [KEY43] });
  assert.equal(max.status, 409, max.text);
  assert.equal(max.json.code, "over_capacity");
  assert.deepEqual(max.json.pushed, ["95-703 C"]);
  assert.equal(head(), before, "nothing written");
  // the browser's helper asks both in turn, each under its own code, and sends each answer in its own field
  const { withConfirms, ApiError } = await import("./api.ts");
  const asked = [];
  const res = await withConfirms(async (confirms) => {
    const r = await undo(confirms);
    if (r.status !== 201) throw new ApiError(r.json.error, r.status, r.json.code ?? null, r.json.pushed ?? null);
    return r.json;
  }, async (code) => (asked.push(code), true));
  assert.deepEqual(asked, ["over_room", "over_capacity"]);
  assert.equal(res.reverted, 2);
  assert.equal(inA(), 4);
  assert.deepEqual(chainOf("schedule.ask_undone").map((d) => [d.overRoomConfirmed, d.overCapacityConfirmed]), [[[KEY43], ["95-703 C 2/1"]]]);
  assert.deepEqual(env.db.list("terms/t1/audit").filter((e) => e.action === "ask_change_undone").map((e) => [e.meta.overRoomConfirmed, e.meta.overCapacityConfirmed]), [[[KEY43], ["95-703 C 2/1"]]]);
});

test("an older single Ask proposal's undo is never asked about a room: refused", async () => {
  fresh({ rows: FOUR_IN_A() });
  // one Ask proposal applied on its own moves x00000004 out of the room; it is the head, so its undo is an Undo
  const one = await call(R.changes, "POST", { email: fx.ERIN, params: t1, body: { student: "x00000004", course: "95-703", to: "95-703 B", reason: "from Ask", baseVersionId: "v1" } });
  assert.equal(one.status, 201, one.text);
  const back = await call(R.revert, "POST", { email: fx.ERIN, params: t1, body: { versionId: head(), confirmOverRoom: [KEY43] } });
  assert.equal(back.status, 400, back.text);
  assert.deepEqual(back.json, { error: HARD43("undo"), code: "over_room" });
  assert.equal(inA(), 3, "nothing written");
});

test("Ask: 'even if it's full' into a full room is offered with the room on the row, and Apply is asked by the server", async () => {
  fresh();
  const ds = dataset();
  const intents = [{ kind: "override_capacity", andrewId: "x00000003", course: "95-703", to: "95-703 A" }];
  const plan = P.expandAskIntents(intents, ds, rowsOf("v1"), unplacedOf("v1"), ds.students, "v1");
  assert.deepEqual(plan.rows.map((r) => [r.student, r.kind, r.to, r.red, r.overCapacity, r.note]), [
    ["x00000003", "override", "95-703 A", true, true, "95-703 A would be past its room's seats with this student (4 / 3 seats in HBH 1002). Apply will ask you first."],
  ]);
  assert.deepEqual(plan.skipped ?? [], [], "not skipped any more");
  // a plain move into the full section still stops (only the person's own 'even if it's full' may go past a room)
  const plain = P.expandAskIntents([{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 A" }], ds, rowsOf("v1"), unplacedOf("v1"), ds.students, "v1");
  assert.deepEqual(plain.rows, []);
  // Apply: the same intents expand to the same plan on the server (no mismatch), which asks about the room
  const apply = (confirms = {}) => post({ kind: "batch", baseVersionId: "v1", reason: "Ask: put x00000003 in A even if it's full", actions: plan.rows.flatMap((r) => r.actions), via: "ask", plan: { id: plan.id, request: "put x00000003 in A even if it's full", intents: plan.intents }, ...confirms });
  const asked = await apply();
  assert.equal(asked.status, 400, asked.text);
  assert.deepEqual(asked.json, { error: Q43(), code: "over_room", pushed: [KEY43] });
  const max = await apply({ confirmOverCapacity: ["95-703 A"] });
  assert.equal(max.json.code, "over_room", "the row's red flag is not the room's confirm");
  const yes = await apply({ confirmOverRoom: asked.json.pushed });
  assert.equal(yes.status, 201, yes.text);
  assert.equal(inA(), 4);
  assert.equal(versionDoc(head()).via, "ask");
  // 2026-11-20 (room-keep.ts): Ask's Apply, confirmed, marks the row it locked in the room
  assert.deepEqual(versionDoc(head()).roomConfirmedAt, { "x00000003|95-703": "95-703 A" });
  // the dialog's title and Ask's button are the room's own
  const { readFileSync } = await import("node:fs");
  const box = readFileSync(new URL("../components/AskBox.tsx", import.meta.url), "utf8");
  assert.match(box, /\(code, message\) => confirm\(\{ title: CONFIRM_TITLE\[code\], body: message, confirmLabel: `Apply \$\{rows\.length\}`, danger: true \}\),/);
});

test("Review's move panel works out the room and the key the server names: a move, an add, and a swap with Also drop", async () => {
  // 95-891 A (TR 9:00) sits in HBH 2002 with two seats and holds x00000001 and x00000002
  fresh({ edit: (ds) => Object.assign(ds.sections.find((s) => s.course === "95-891" && s.section === "A"), { room: "HBH 2002", roomCapacity: 2 }) });
  const ds = dataset();
  const base = rowsOf("v1");
  const panel = (student, course, to, alsoDrop = null) => V.movePushes(ds, base, student, course, to, alsoDrop);
  // a move
  const moved = panel("x00000003", "95-703", "95-703 A");
  assert.deepEqual(moved.map(V.roomPushSentence), ["HBH 1002 would have 4 students at the same moment and it has 3 seats, 1 over (95-703 A)."]);
  const askedMove = await move("x00000003", "95-703 A");
  assert.deepEqual(askedMove.json.pushed, moved.map(V.roomPushKey));
  // sent with the panel's own keys, the save needs no second question
  assert.equal((await move("x00000003", "95-703 A", { confirmOverRoom: moved.map(V.roomPushKey) })).status, 201);
  // an add: x00000004's 95-891 is unplaced
  fresh({ edit: (d) => Object.assign(d.sections.find((s) => s.course === "95-891" && s.section === "A"), { room: "HBH 2002", roomCapacity: 2 }) });
  const added = panel("x00000004", "95-891", "95-891 A");
  assert.deepEqual(added.map(V.roomPushKey), ["HBH 2002 · 95-891 A 3/2"]);
  const addBody = (extra = {}) => ({ kind: "add", baseVersionId: "v1", reason: "place by hand", assignments: [...base, ["x00000004", "95-891", "95-891 A", true]], unplaced: unplacedOf("v1").filter((u) => !(u[0] === "x00000004" && u[1] === "95-891")), summary: fx.SUMMARY, change: { student: "x00000004", course: "95-891" }, ...extra });
  const askedAdd = await post(addBody());
  assert.equal(askedAdd.json.code, "over_room", askedAdd.text);
  assert.deepEqual(askedAdd.json.pushed, added.map(V.roomPushKey));
  assert.equal((await post(addBody({ confirmOverRoom: added.map(V.roomPushKey) }))).status, 201);
  // a swap with "Also drop": x00000101 takes 95-891 A and drops 93-801 in the same save
  fresh({ edit: (d) => Object.assign(d.sections.find((s) => s.course === "95-891" && s.section === "A"), { room: "HBH 2002", roomCapacity: 2 }) });
  const swapped = panel("x00000101", "95-891", "95-891 A", "93-801");
  assert.deepEqual(swapped.map(V.roomPushKey), ["HBH 2002 · 95-891 A 3/2"]);
  const swapBody = (extra = {}) => ({ kind: "swap", baseVersionId: "v1", reason: "swap by hand", assignments: [...base.filter((r) => !(r[0] === "x00000101" && r[1] === "93-801")), ["x00000101", "95-891", "95-891 A", true]], unplaced: unplacedOf("v1"), summary: fx.SUMMARY, change: { student: "x00000101", course: "95-891", alsoDrop: "93-801" }, ...extra });
  const askedSwap = await post(swapBody());
  assert.equal(askedSwap.json.code, "over_room", askedSwap.text);
  assert.deepEqual(askedSwap.json.pushed, swapped.map(V.roomPushKey));
  assert.equal((await post(swapBody({ confirmOverRoom: swapped.map(V.roomPushKey) }))).status, 201);
  // a pick with a seat, and a move inside the room, name no room
  assert.deepEqual(panel("x00000003", "95-703", "95-703 C"), []);
  assert.deepEqual(panel("x00000001", "95-703", "95-703 A"), []);
});
