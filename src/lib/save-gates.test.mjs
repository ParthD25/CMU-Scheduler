// node --test src/lib/save-gates.test.mjs — 2026-11-09, the owner's rules on a save, through the REAL versions and
// restore routes on the in-memory Firestore (test-firestore.mjs). store.ts createVersion:
//   * a seat past a section's max inside its room is saved once the section's key is confirmed;
//   * a seat past a ROOM's seats is a question of its own (2026-11-20; refused outright before): 400 over_room with
//     `pushed` naming the room and its numbers, nothing written; saved once `confirmOverRoom` names exactly that, and
//     recorded (`overRoomConfirmed`). The section-max confirmation never answers it. A room the base version already
//     holds past its seats never blocks a save that adds nobody to it;
//   * an undo or a restore that would fill a room past its seats relative to the head is asked the same way;
//   * a re-import and a build are still refused, with no question;
//   * moving, dropping or unlocking a Master-sheet placement asks first (400 master_lock naming the pairs), and the
//     confirmed pairs are in the audit; the version records where each other lock came from (lockOrigins);
//   * a save never places a student into a course they are exempt from (400, no confirmation).
// Synthetic ids only.
//   95-703 A: MW 9:00, max 3, alone in HBH 1002. 95-703 B: MW 13:00, max 3. 95-703 C: TR 9:00, max 1, empty.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");

const versions = await import(new URL("../app/api/terms/[termId]/runs/[runId]/versions/route.ts", import.meta.url).href);
const restoreRoute = await import(new URL("../app/api/terms/[termId]/runs/[runId]/restore/route.ts", import.meta.url).href);
const r1 = { termId: "t1", runId: "r1" };
const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));
const ungz = (b) => JSON.parse(gunzipSync(b).toString());

let env;
/** `seats`: HBH 1002's seats (95-703 A's room); `rows`: v1's rows instead of the fixture's; `exemptions`; `master`. */
function fresh({ seats = 5, rows = null, exemptions = {}, master = null } = {}) {
  env = installTestFirestore();
  fx.seedWorld(env);
  const ds = fx.dataset();
  const a = ds.sections.find((s) => s.course === "95-703" && s.section === "A");
  Object.assign(a, { capacity: Math.min(3, seats), maxEnrollment: 3, room: "HBH 1002", roomCapacity: seats });
  ds.recordsMax = true;
  ds.exemptions = exemptions;
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds) });
  if (rows) env.seed("terms/t1/runs/r1/versions/v1", { ...env.db.read("terms/t1/runs/r1/versions/v1"), assignments: gz(rows) });
  if (master) env.seed("terms/t1/runs/r1", { ...env.db.read("terms/t1/runs/r1"), masterLocks: gz(master) });
  for (const e of [fx.ERIN, fx.ED, fx.SUPER]) forgetNoAccess(e);
}
const head = () => env.db.read("terms/t1/runs/r1").headVersionId;
const versionOf = (id) => env.db.read(`terms/t1/runs/r1/versions/${id}`);
const rowsOf = (id) => ungz(versionOf(id).assignments);
const unplacedOf = (id) => ungz(versionOf(id).unplaced);
const inA = (id) => rowsOf(id).filter((r) => r[2] === "95-703 A").length;
const { overMaxEvents } = await import("./over-max.ts");
/** 2026-11-20: HBH 1002 with a fourth student in its three seats, as a save's question names it and as it is recorded. */
const KEY43 = "HBH 1002 · 95-703 A 4/3";
const Q43 = (close = "Save anyway?") => `HBH 1002 would have 4 students at the same moment and it has 3 seats, 1 over (95-703 A). ${close}`;
/** What was recorded: the chain entries' details of one type, and the term audit rows' meta of one action. */
const chainOf = (type) => env.db.list("audit_chain").map((d) => d.data ?? d).filter((e) => e.type === type).map((e) => e.details);
const auditOf = (action) => env.db.list("terms/t1/audit").filter((e) => e.action === action).map((e) => e.meta);
/** The rooms past their seats on a version, as the Dashboard, Results and Export count them: [label, students, seats]. */
const roomsOver = (path = `terms/t1/runs/r1/versions/${head()}`) => {
  const ds = ungz(env.db.read("terms/t1/datasets/ds1").blob);
  return overMaxEvents(ds.sections, ungz(env.db.read(path).assignments), ds.recordsMax).filter((e) => e.kind === "room").map((e) => [e.key, e.load, e.capacity]);
};
/** A save was asked about HBH 1002 at 4 / 3 and wrote nothing. */
function assertAsked(res, close, why = "") {
  assert.equal(res.status, 400, `${why} ${res.text}`);
  assert.deepEqual(res.json, { error: Q43(close), code: "over_room", pushed: [KEY43] }, why);
}

/** Review's move panel: one pair moves to `to` (locked as the panel does by default), on the base given. */
const move = (base, student, to, extra = {}, course = "95-703") =>
  fx.call(versions, "POST", {
    email: fx.ERIN,
    params: r1,
    body: {
      kind: "move",
      baseVersionId: base,
      reason: "moved by hand",
      assignments: rowsOf(base).map((r) => (r[0] === student && r[1] === course ? [r[0], r[1], to, true] : r)),
      unplaced: unplacedOf(base),
      summary: fx.SUMMARY,
      change: { student, course },
      ...extra,
    },
  }, env);

test("past the max inside the room: asked, then saved once the section is confirmed", async () => {
  fresh({ seats: 5 });
  const asked = await move("v1", "x00000003", "95-703 A");
  assert.equal(asked.status, 400, asked.text);
  assert.equal(asked.json.code, "over_capacity");
  assert.deepEqual(asked.json.pushed, ["95-703 A"]);
  const saved = await move("v1", "x00000003", "95-703 A", { confirmOverCapacity: asked.json.pushed });
  assert.equal(saved.status, 201, saved.text);
  assert.equal(inA(head()), 4, "4 in a 5-seat room, past the max of 3");
});

// 2026-11-20 (re-pinned once; build plan 8.2 and 10, the meeting of 2026-11-17): a person's own save past a room's
// seats used to be refused whatever was confirmed. It is now a question that names the room and its numbers; the
// save goes through once exactly that is confirmed, the confirm is recorded, and the room is still counted.
test("past the room's seats: asked by the room and its numbers, saved once that is confirmed, recorded, and still counted", async () => {
  fresh({ seats: 3 }); // a room no bigger than the max: 3 / 3 now
  const nothing = [
    {},
    { confirmOverCapacity: ["95-703 A"] }, // the section-max tick never answers for a room
    { confirmOverCapacity: true },
    { confirmOverCapacity: [KEY43] }, // nor the room's key in the section-max field
    { confirmOverRoom: true }, // a blanket yes confirms nothing
    { confirmOverRoom: ["HBH 1002 · 95-703 A"] }, // the bare label: no numbers, so no amount was shown
    { confirmOverRoom: ["95-703 A"] }, // a section key
    { confirmOverRoom: ["HBH 1002 · 95-703 A 5/3"] }, // other numbers
    { confirmOverRoom: ["HBH 1002 · 95-703 A 4/4"] },
    { confirmOverRoom: ["HBH 1004 · 95-703 B 4/3"] }, // another room
  ];
  for (const extra of nothing) {
    assertAsked(await move("v1", "x00000003", "95-703 A", extra), "Save anyway?", JSON.stringify(extra));
    assert.equal(head(), "v1", "nothing written");
  }
  assert.deepEqual([chainOf("schedule.move"), auditOf("move")], [[], []], "nothing recorded");
  // a hand batch (an override) is asked the same way
  const batchBody = (extra) => ({ kind: "batch", baseVersionId: "v1", reason: "override", actions: [{ kind: "override", andrewId: "x00000003", course: "95-703", to: "95-703 A" }], ...extra });
  assertAsked(await fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: batchBody({ confirmOverCapacity: ["95-703 A"] }) }, env), "Save anyway?", "a hand batch");
  assert.equal(head(), "v1");
  // the room named with the numbers shown: saved, with no section-max confirmation needed for the section inside it
  const saved = await move("v1", "x00000003", "95-703 A", { confirmOverRoom: [KEY43] });
  assert.equal(saved.status, 201, saved.text);
  assert.equal(inA(head()), 4, "4 in the 3-seat room");
  // the record: the room and its numbers, on the chain and on the term's log; it is not a section-max confirm
  assert.deepEqual(chainOf("schedule.move").map((d) => [d.overRoomConfirmed, d.overCapacityConfirmed]), [[[KEY43], undefined]]);
  assert.deepEqual(auditOf("move").map((m) => [m.overRoomConfirmed, m.overCapacityConfirmed]), [[[KEY43], undefined]]);
  // confirmed, and still counted: the Dashboard, Results and Export read the room as past its seats
  assert.deepEqual(roomsOver(), [["HBH 1002 · 95-703 A", 4, 3]]);
  // the hand batch saves the same way on a fresh term, and its record says the same
  fresh({ seats: 3 });
  const batch = await fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: batchBody({ confirmOverRoom: [KEY43] }) }, env);
  assert.equal(batch.status, 201, batch.text);
  assert.deepEqual(chainOf("schedule.batch").map((d) => d.overRoomConfirmed), [[KEY43]]);
  assert.deepEqual(auditOf("batch").map((m) => m.overRoomConfirmed), [[KEY43]]);
  assert.deepEqual(roomsOver(), [["HBH 1002 · 95-703 A", 4, 3]]);
});

test("a room confirm stands for the numbers shown: a room that grew since is asked again, and it never waives another section's max", async () => {
  fresh({ seats: 3 });
  const asked = await move("v1", "x00000003", "95-703 A");
  assertAsked(asked, "Save anyway?");
  // meanwhile another save, confirmed, takes the room to 4 / 3
  const other = await move("v1", "x00000004", "95-703 A", { confirmOverRoom: [KEY43] });
  assert.equal(other.status, 201, other.text);
  const v2 = head();
  // the first save again on the new head, with the key it was shown: 5 / 3 was never shown, so it is asked again
  const again = await move(v2, "x00000003", "95-703 A", { confirmOverRoom: asked.json.pushed });
  assert.equal(again.status, 400, again.text);
  assert.deepEqual(again.json, {
    error: "HBH 1002 would have 5 students at the same moment and it has 3 seats, 2 over (95-703 A). Save anyway?",
    code: "over_room",
    pushed: ["HBH 1002 · 95-703 A 5/3"],
  });
  assert.equal(head(), v2, "nothing written");
  const yes = await move(v2, "x00000003", "95-703 A", { confirmOverRoom: again.json.pushed });
  assert.equal(yes.status, 201, yes.text);
  assert.deepEqual(chainOf("schedule.move").map((d) => d.overRoomConfirmed), [[KEY43], ["HBH 1002 · 95-703 A 5/3"]]);
  // one batch that fills HBH 1002 and pushes 95-703 C (max 1) past its max: the room's confirm answers for the room
  // only, the section's for the section only, and each is recorded in its own field
  fresh({ seats: 3 });
  const body = (extra) => ({
    kind: "batch", baseVersionId: "v1", reason: "two overrides",
    actions: [
      { kind: "override", andrewId: "x00000003", course: "95-703", to: "95-703 A" },
      { kind: "override", andrewId: "x00000004", course: "95-703", to: "95-703 C" },
      { kind: "override", andrewId: "x00000102", course: "95-703", to: "95-703 C" },
    ],
    ...extra,
  });
  const post = (extra) => fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: body(extra) }, env);
  assertAsked(await post({ confirmOverCapacity: ["95-703 C", "95-703 A"] }), "Save anyway?", "the room is asked first");
  const max = await post({ confirmOverRoom: [KEY43] });
  assert.equal(max.status, 400, max.text);
  assert.equal(max.json.code, "over_capacity", "the room's confirm never waives another section's max");
  assert.deepEqual(max.json.pushed, ["95-703 C"]);
  assert.equal(head(), "v1");
  const both = await post({ confirmOverRoom: [KEY43], confirmOverCapacity: max.json.pushed });
  assert.equal(both.status, 201, both.text);
  assert.deepEqual(chainOf("schedule.batch").map((d) => [d.overRoomConfirmed, d.overCapacityConfirmed]), [[[KEY43], ["95-703 C 2/1"]]]);
});

// 2026-11-20 (re-pinned once): the undo and the restores below used to be refused. They are a person's own saves: each
// is asked about the room with its numbers, saved once that is confirmed, and recorded.
// 2026-11-20, later (the owner: past a room a build keeps only the Master sheet's own placements and rows a person saved
// with the room confirmed; room-keep.ts). A confirmed save records the locked rows it put in the room on the version
// (`roomConfirmedAt`); every later save carries them while they stay put; a move or an unlock drops them; an undo or
// a restore that puts one back where it was confirmed, with the room confirmed again, has it again.
test("each confirmed save marks the locked rows it put in the room, later saves carry them, and a move drops them", async () => {
  const MARK = { "x00000003|95-703": "95-703 A" };
  const markOf = (id = head()) => versionOf(id).roomConfirmedAt;
  fresh({ seats: 3 });
  // a move with the room confirmed: marked
  assert.equal((await move("v1", "x00000003", "95-703 A", { confirmOverRoom: [KEY43] })).status, 201);
  const marked = head();
  assert.deepEqual(markOf(), MARK);
  // an unrelated save carries it
  assert.equal((await move(head(), "x00000102", "95-703 C")).status, 201);
  assert.deepEqual(markOf(), MARK);
  // a move out of the room drops it
  assert.equal((await move(head(), "x00000003", "95-703 B")).status, 201);
  assert.equal(markOf(), undefined);
  // the undo puts it back, asked and confirmed: marked again
  const undone = await fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "undo", baseVersionId: head(), confirmOverRoom: [KEY43] } }, env);
  assert.equal(undone.status, 201, undone.text);
  assert.deepEqual(markOf(), MARK);
  // History's restore of the marked version, confirmed
  assert.equal((await move(head(), "x00000003", "95-703 B")).status, 201);
  const restored = await fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "restore", baseVersionId: head(), fromVersionId: marked, confirmOverRoom: [KEY43] } }, env);
  assert.equal(restored.status, 201, restored.text);
  assert.deepEqual(markOf(), MARK);
  // Restore run of the marked version, confirmed: the new run's version has it
  assert.equal((await move(head(), "x00000003", "95-703 B")).status, 201);
  const asRun = await fx.call(restoreRoute, "POST", { email: fx.ERIN, params: r1, body: { baseRunId: "r1", fromVersionId: marked, confirmOverRoom: [KEY43] } }, env);
  assert.equal(asRun.status, 201, asRun.text);
  assert.deepEqual(env.db.read(`terms/t1/runs/${asRun.json.run.id}/versions/${asRun.json.version.id}`).roomConfirmedAt, MARK);
  // a hand batch with the room confirmed marks the row it locked there
  fresh({ seats: 3 });
  const batch = await fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "batch", baseVersionId: "v1", reason: "override", actions: [{ kind: "override", andrewId: "x00000003", course: "95-703", to: "95-703 A" }], confirmOverRoom: [KEY43] } }, env);
  assert.equal(batch.status, 201, batch.text);
  assert.deepEqual(rowsOf(head()).find((r) => r[0] === "x00000003" && r[1] === "95-703"), ["x00000003", "95-703", "95-703 A", true]);
  assert.deepEqual(markOf(), MARK);
  // a save that confirms no room never marks a row, even one it locks in a room past its seats it did not grow
  fresh({ seats: 3, rows: [...fx.assignments(), ["x00000004", "95-703", "95-703 A", false]].filter((r) => !(r[0] === "x00000004" && r[2] === "95-703 B")) });
  const lock = await fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "lock", baseVersionId: "v1", reason: "keep", change: { student: "x00000004", course: "95-703" } } }, env);
  assert.equal(lock.status, 201, lock.text);
  assert.equal(markOf(), undefined);
});

test("a room the base already holds past its seats never blocks a save that adds nobody to it; undo and restore that refill it are asked, then saved and recorded", async () => {
  // v1 as the Master sheet left it: 4 in 95-703 A's 3-seat room
  const rows = [...fx.assignments(), ["x00000004", "95-703", "95-703 A", false]].filter((r) => !(r[0] === "x00000004" && r[2] === "95-703 B"));
  fresh({ seats: 3, rows });
  assert.equal(inA("v1"), 4);
  // an unrelated save: x00000102 B → C
  const elsewhere = await move("v1", "x00000102", "95-703 C");
  assert.equal(elsewhere.status, 201, elsewhere.text);
  // a move out of the room
  const moveOut = async () => {
    const out = await move(head(), "x00000004", "95-703 B");
    assert.equal(out.status, 201, out.text);
    assert.equal(inA(head()), 3);
    return head();
  };
  const v3 = await moveOut();
  // undo of the move out would put the fourth student back in three seats: asked, nothing written
  const undo = (extra = {}) => fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "undo", baseVersionId: head(), ...extra } }, env);
  for (const extra of [{}, { confirmOverRoom: true }, { confirmOverCapacity: ["95-703 A"] }, { confirmOverRoom: ["HBH 1002 · 95-703 A"] }]) {
    assertAsked(await undo(extra), "Undo anyway?", JSON.stringify(extra));
    assert.equal(head(), v3, "nothing written");
  }
  const undone = await undo({ confirmOverRoom: [KEY43] });
  assert.equal(undone.status, 201, undone.text);
  assert.equal(inA(head()), 4);
  assert.deepEqual(chainOf("schedule.undo").map((d) => d.overRoomConfirmed), [[KEY43]]);
  assert.deepEqual(auditOf("undo").map((m) => m.overRoomConfirmed), [[KEY43]]);
  assert.deepEqual(roomsOver(), [["HBH 1002 · 95-703 A", 4, 3]], "still counted");
  // a restore of v1 in this run (History's version restore), the same
  const v5 = await moveOut();
  const restore = (extra = {}) => fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "restore", baseVersionId: head(), fromVersionId: "v1", ...extra } }, env);
  assertAsked(await restore(), "Restore anyway?");
  assert.equal(head(), v5);
  const restored = await restore({ confirmOverRoom: [KEY43] });
  assert.equal(restored.status, 201, restored.text);
  assert.deepEqual(chainOf("schedule.restore").map((d) => d.overRoomConfirmed), [[KEY43]]);
  assert.deepEqual(auditOf("restore").map((m) => [m.scope, m.overRoomConfirmed]), [["version", [KEY43]]]);
  // and as a new run (Restore run, "new draft from FINAL")
  const v7 = await moveOut();
  const asRun = (fromVersionId, extra = {}) => fx.call(restoreRoute, "POST", { email: fx.ERIN, params: r1, body: { baseRunId: env.db.read("terms/t1").headRunId, fromVersionId, ...extra } }, env);
  assertAsked(await asRun("v1"), "Restore anyway?");
  assertAsked(await asRun("v1", { confirmOverCapacity: ["95-703 A"], confirmOverRoom: true }), "Restore anyway?");
  assert.equal(env.db.read("terms/t1").headRunId, "r1", "no new run");
  // restoring the head itself as a new run adds nobody to the room
  const fine = await asRun(v7);
  assert.equal(fine.status, 201, fine.text);
  assert.deepEqual(chainOf("schedule.restore").filter((d) => d.scope === "run").map((d) => d.overRoomConfirmed), [undefined], "no room grown, nothing recorded");
  // the earlier version, once the room is confirmed: a new run, with the record on the chain and on the term's log
  const draft = await asRun("v1", { confirmOverRoom: [KEY43] });
  assert.equal(draft.status, 201, draft.text);
  assert.equal(env.db.read("terms/t1").headRunId, draft.json.run.id);
  assert.deepEqual(chainOf("schedule.restore").filter((d) => d.scope === "run").map((d) => d.overRoomConfirmed), [undefined, [KEY43]]);
  assert.deepEqual(auditOf("restore").filter((m) => m.scope === "run").map((m) => m.overRoomConfirmed), [undefined, [KEY43]]);
  const doc = env.db.read(`terms/t1/runs/${draft.json.run.id}`);
  assert.deepEqual(roomsOver(`terms/t1/runs/${draft.json.run.id}/versions/${doc.headVersionId}`), [["HBH 1002 · 95-703 A", 4, 3]], "still counted on the new run");
});

test("a Master-sheet placement asks by pair before it moves or unlocks; the confirmation is audited and the new lock's origin recorded", async () => {
  const rows = fx.assignments().map((r) => (r[0] === "x00000003" ? [r[0], r[1], r[2], true] : r));
  fresh({ rows, master: [["x00000003", "95-703", "95-703 B"]] });
  const asked = await move("v1", "x00000003", "95-703 C");
  assert.equal(asked.status, 400, asked.text);
  assert.deepEqual(asked.json, {
    error: "This placement came from the Master sheet: x00000003 95-703: 95-703 B → 95-703 C. Move it anyway?",
    code: "master_lock",
    pushed: ["x00000003|95-703"],
  });
  assert.equal(head(), "v1", "nothing written");
  const unlock = await fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "unlock", baseVersionId: "v1", reason: "free it", change: { student: "x00000003", course: "95-703" } } }, env);
  assert.equal(unlock.status, 400, unlock.text);
  assert.equal(unlock.json.code, "master_lock");
  const saved = await move("v1", "x00000003", "95-703 C", { confirmMasterLocks: asked.json.pushed });
  assert.equal(saved.status, 201, saved.text);
  const v = versionOf(head());
  assert.deepEqual(v.lockOrigins, { "x00000003|95-703": "hand" });
  const chain = env.db.list("audit_chain").map((d) => d.data ?? d).filter((e) => e.type === "schedule.move");
  const details = chain.map((e) => e.details).find((d) => d?.masterLocksConfirmed);
  assert.deepEqual(details?.masterLocksConfirmed, ["x00000003 95-703: 95-703 B → 95-703 C"]);
  // the run's Master rows never reach a page
  const run = await fx.call(versions, "GET", { email: fx.ERIN, params: r1 }, env);
  assert.equal(JSON.stringify(run.json).includes("masterLocks"), false);
});

test("a placement into a course the student is exempt from is refused, with no confirmation", async () => {
  fresh({ exemptions: { x00000003: ["95-891"] } });
  const body = (extra = {}) => ({
    kind: "add",
    baseVersionId: "v1",
    reason: "place by hand",
    assignments: [...rowsOf("v1"), ["x00000003", "95-891", "95-891 A", true]],
    unplaced: unplacedOf("v1").filter((u) => !(u[0] === "x00000003" && u[1] === "95-891")),
    summary: fx.SUMMARY,
    change: { student: "x00000003", course: "95-891" },
    ...extra,
  });
  for (const extra of [{}, { confirmOverCapacity: ["95-891 A"] }]) {
    const res = await fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: body(extra) }, env);
    assert.equal(res.status, 400, res.text);
    assert.equal(res.json.error, "x00000003 is exempt from 95-891 this term, so it can't be placed there. Remove the exemption on Upload first.");
    assert.equal(head(), "v1");
  }
  // the same student with no exemption on file is placed
  fresh({});
  const ok = await fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: body() }, env);
  assert.equal(ok.status, 201, ok.text);
});

test("a build records its Master-locked rows from the stored seed, never from the page, and a rebuild's other locks are its own", async () => {
  fresh({});
  // the dataset's Master seed: x00000001 in 95-703 A and x00000003 in 95-703 C (the build keeps the first locked)
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), seed: gz([["x00000001", "95-703", "95-703 A"], ["x00000003", "95-703", "95-703 C"]]) });
  const runs = await import(new URL("../app/api/terms/[termId]/runs/route.ts", import.meta.url).href);
  const rows = fx.assignments().map((r) => ((r[0] === "x00000001" || r[0] === "x00000003") && r[1] === "95-703" ? [r[0], r[1], r[2], true] : r));
  const built = await fx.call(runs, "POST", { email: fx.ERIN, params: { termId: "t1" }, body: { kind: "engine", datasetId: "ds1", settings: {}, programs: [], baseRunId: "r1", assignments: rows, unplaced: fx.unplaced(), summary: fx.SUMMARY } }, env);
  assert.equal(built.status, 201, built.text);
  const runId = built.json.run.id;
  assert.equal("masterLocks" in built.json.run, false, "never sent to a page");
  const doc = env.db.read(`terms/t1/runs/${runId}`);
  // x00000001 95-703 is locked at its Master section; x00000003 is locked at B, not the seed's C, so a lock of the build's own
  assert.deepEqual(ungz(doc.masterLocks), [["x00000001", "95-703", "95-703 A"]]);
  const v1 = env.db.read(`terms/t1/runs/${runId}/versions/${doc.headVersionId}`);
  assert.deepEqual(v1.lockOrigins, { "x00000003|95-703": "rebuild" });
  const L = await import("./lock-origin.ts");
  const master = L.masterLocksOf(ungz(doc.masterLocks));
  assert.equal(L.lockOriginOf(["x00000001", "95-703", "95-703 A", true], master, v1.lockOrigins), "master");
  assert.equal(L.lockOriginOf(["x00000003", "95-703", "95-703 B", true], master, v1.lockOrigins), "rebuild");
  assert.equal(L.lockOriginOf(["x00000002", "95-703", "95-703 A", false], master, v1.lockOrigins), null);
});

// ---------- the PR review's findings (2026-11-09) ----------

const runsRoute = await import(new URL("../app/api/terms/[termId]/runs/route.ts", import.meta.url).href);
const revertRoute = await import(new URL("../app/api/terms/[termId]/changes/revert/route.ts", import.meta.url).href);
const createRun = (body) => fx.call(runsRoute, "POST", { email: fx.ERIN, params: { termId: "t1" }, body: { datasetId: "ds1", settings: {}, programs: [], summary: fx.SUMMARY, unplaced: fx.unplaced(), ...body } }, env);
const withA = (student) => fx.assignments().map((r) => (r[0] === student && r[1] === "95-703" ? [r[0], r[1], "95-703 A", true] : r));

test("a reimport that fills a room past its seats relative to its source is refused; one that adds nobody to it is saved", async () => {
  fresh({ seats: 3 }); // 95-703 A: 3 / 3
  const reimport = { filename: "schedule.xlsx", applied: 1, rejected: 0 };
  const past = await createRun({ kind: "reimport", baseRunId: "r1", source: { runId: "r1", versionId: "v1" }, assignments: withA("x00000003"), reimport });
  assert.equal(past.status, 400, past.text);
  assert.deepEqual(past.json, {
    error: "This re-import would put more students in a room than it has seats at the same moment: HBH 1002 · 95-703 A, 4 / 3 seats (3 before). Pick another section, or ask the office for a larger room.",
    code: "over_room",
  });
  // 2026-11-20: a re-import stays a refusal (no `pushed`, so no page asks), whatever it carries
  const named = await createRun({ kind: "reimport", baseRunId: "r1", source: { runId: "r1", versionId: "v1" }, assignments: withA("x00000003"), reimport, confirmOverRoom: [KEY43] });
  assert.deepEqual(named.json, past.json, "confirmOverRoom is not read on a re-import");
  assert.equal(env.db.read("terms/t1").headRunId, "r1", "no new run");
  // with no source it is read against the term's head version
  const noSource = await createRun({ kind: "reimport", baseRunId: "r1", source: null, assignments: withA("x00000003"), reimport });
  assert.equal(noSource.status, 400, noSource.text);
  assert.equal(noSource.json.code, "over_room");
  const same = await createRun({ kind: "reimport", baseRunId: "r1", source: { runId: "r1", versionId: "v1" }, assignments: fx.assignments(), reimport });
  assert.equal(same.status, 201, same.text);
});

// 2026-11-20 (re-pinned once). History: a run built with the old "Allow seats over the max" switch on was exempt from the
// room check on a restore or an undo until 2026-11-10, then refused in its own words ("... it can't be undone now that a
// room's seats are a hard limit."). A person's own undo and restore now ask about a room, and such a run is asked the
// same question as any other: the room, its numbers, and saved once confirmed.
test("a run built with Allow seats over the max on is asked about the room on an undo and a restore like any other run", async () => {
  // r1 was built with the switch on and seated a fourth student in 95-703 A's 3-seat room
  const rows = [...fx.assignments(), ["x00000004", "95-703", "95-703 A", false]].filter((r) => !(r[0] === "x00000004" && r[2] === "95-703 B"));
  fresh({ seats: 3, rows });
  const r1doc = env.db.read("terms/t1/runs/r1");
  env.seed("terms/t1/runs/r1", { ...r1doc, settings: { ...r1doc.settings, allowOverCapacity: true } });
  const out = await move("v1", "x00000004", "95-703 B");
  assert.equal(out.status, 201, out.text);
  const v2 = head();
  // in the run: an undo would put the fourth student back past the room
  const undo = await fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "undo", baseVersionId: v2 } }, env);
  assertAsked(undo, "Undo anyway?");
  assert.doesNotMatch(undo.json.error, /Allow seats over the max|hard limit/);
  assert.equal(head(), v2, "nothing written");
  // a build becomes the head (3 / 3); Restore run of the switch-on build's v1 is asked the same way
  const off = await createRun({ kind: "engine", baseRunId: "r1", source: null, assignments: fx.assignments() });
  assert.equal(off.status, 201, off.text);
  const restored = await fx.call(restoreRoute, "POST", { email: fx.ERIN, params: r1, body: { baseRunId: off.json.run.id, fromVersionId: "v1" } }, env);
  assertAsked(restored, "Restore anyway?");
  assert.equal(env.db.read("terms/t1").headRunId, off.json.run.id, "no new run");
  // its v2, within the room, restores as any run's would
  const fine = await fx.call(restoreRoute, "POST", { email: fx.ERIN, params: r1, body: { baseRunId: off.json.run.id, fromVersionId: v2 } }, env);
  assert.equal(fine.status, 201, fine.text);
  // and its v1 once the room is confirmed (the head, the copy of v2, holds 3 there)
  const yes = await fx.call(restoreRoute, "POST", { email: fx.ERIN, params: r1, body: { baseRunId: fine.json.run.id, fromVersionId: "v1", confirmOverRoom: restored.json.pushed } }, env);
  assert.equal(yes.status, 201, yes.text);
  assert.deepEqual(chainOf("schedule.restore").map((d) => d.overRoomConfirmed), [undefined, [KEY43]]);
  assert.equal(env.db.read(`terms/t1/runs/${yes.json.run.id}`).settings.allowOverCapacity, true, "the run's stored settings come along as they were");
});

// 2026-11-20 (re-pinned once; the owner's decision, build plan 8.2): this pinned that a first build re-sending the
// Master sheet's own four rows in a 3-seat room was REFUSED (the fire limit took one out, so a page keeping all four
// was not the engine's). A build now keeps the office's placements where they are, so the same rows are saved, the
// room stays counted as OVER ROOM, and the run records what was kept. What the build adds on top is still refused.
test("a build is held to the room on the server: what it adds past a room is refused, the Master rows' own overflow is kept and recorded", async () => {
  // 2026-11-10 (PR 2; review item 5): createRun used to check rooms on a reimport only
  // (PR 2 review: "0 before", was "3 before": the head's three rows there are unlocked rows of students the build
  // covers, which the engine places again, so they are not the baseline; only kept rows are)
  fresh({ seats: 3 }); // 95-703 A: 3 / 3 in HBH 1002
  const past = await createRun({ kind: "engine", baseRunId: "r1", source: null, assignments: withA("x00000003") });
  assert.equal(past.status, 400, past.text);
  assert.deepEqual(past.json, {
    error: "This build would put more students in a room than it has seats at the same moment: HBH 1002 · 95-703 A, 4 / 3 seats (0 before). The build never adds a student to a room that is at or past its seats. Build again.",
    code: "over_room",
  });
  assert.equal(env.db.read("terms/t1").headRunId, "r1", "no new run");
  // a first build (no head to keep rows from): the Master sheet itself puts four in the room, and the build keeps them
  const four = ["x00000001", "x00000002", "x00000101", "x00000003"];
  const first = (seeded) => {
    fresh({ seats: 3 }); // a fresh term: the dataset (with its Master seed) is read once and cached
    env.seed("terms/t1", { ...env.db.read("terms/t1"), headRunId: null });
    env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), seed: gz(seeded.map((a) => [a, "95-703", "95-703 A"])) });
  };
  const rows = fx.assignments().map((r) => (r[1] === "95-703" && four.includes(r[0]) ? [r[0], r[1], "95-703 A", true] : r));
  // a row merely SENT as locked is not a kept row: the stored seed names three of the four, so the fourth is the build's
  first(four.slice(0, 3));
  const forged = await createRun({ kind: "engine", baseRunId: null, source: null, assignments: rows });
  assert.equal(forged.status, 400, forged.text);
  assert.deepEqual([forged.json.code, forged.json.pushed], ["over_room", undefined], "a refusal, never a question");
  assert.match(forged.json.error, /HBH 1002 · 95-703 A, 4 \/ 3 seats \(3 before\)\. The build never adds a student to a room that is at or past its seats\. Build again\.$/);
  assert.equal(env.db.read("terms/t1").headRunId, null, "no run");
  // a Master row sent UNLOCKED is not kept either (the engine places an unlocked row again, within the room)
  first(four);
  const loose = await createRun({ kind: "engine", baseRunId: null, source: null, assignments: rows.map((r) => (r[0] === "x00000003" && r[1] === "95-703" ? [r[0], r[1], r[2], false] : r)) });
  assert.equal(loose.status, 400, loose.text);
  assert.match(loose.json.error, /HBH 1002 · 95-703 A, 4 \/ 3 seats \(3 before\)/);
  // the seed names all four, all locked: the Master sheet's own overflow is saved as it is
  first(four);
  const kept4 = await createRun({ kind: "engine", baseRunId: null, source: null, assignments: rows });
  assert.equal(kept4.status, 201, kept4.text);
  const run4 = kept4.json.run.id;
  assert.equal(env.db.read("terms/t1").headRunId, run4);
  const v4 = `terms/t1/runs/${run4}/versions/${kept4.json.version.id}`;
  assert.equal(ungz(env.db.read(v4).assignments).filter((r) => r[2] === "95-703 A" && r[3]).length, 4, "all four still locked in 95-703 A");
  assert.deepEqual(roomsOver(v4), [["HBH 1002 · 95-703 A", 4, 3]], "still counted as OVER ROOM wherever the rows are read");
  // recorded as kept, with its numbers, and never as confirmed: nobody was asked (Mark final asks)
  assert.deepEqual(chainOf("schedule.run_created").map((d) => [d.overRoomKept, d.overRoomConfirmed, d.overRoomCount]), [[[KEY43], undefined, undefined]]);
  assert.deepEqual(auditOf("run_created").map((m) => [m.overRoomKept, m.overRoomConfirmed]), [[[KEY43], undefined]]);
  // one more on top of the kept rows is the build's own, and refused: unlocked, or locked but in neither the seed nor
  // the version the build started from
  for (const locked of [false, true]) {
    const more = rows.map((r) => (r[0] === "x00000004" && r[1] === "95-703" ? [r[0], r[1], "95-703 A", locked] : r));
    const refused = await createRun({ kind: "engine", baseRunId: run4, source: null, assignments: more });
    assert.equal(refused.status, 400, refused.text);
    assert.deepEqual(refused.json, {
      error: "This build would put more students in a room than it has seats at the same moment: HBH 1002 · 95-703 A, 5 / 3 seats (4 before). The build never adds a student to a room that is at or past its seats. Build again.",
      code: "over_room",
    });
  }
  // a rebuild that keeps the four (locked in the version it starts from) is saved again, and records them again
  const again = await createRun({ kind: "engine", baseRunId: run4, source: { runId: run4, versionId: kept4.json.version.id }, assignments: rows });
  assert.equal(again.status, 201, again.text);
  assert.deepEqual(chainOf("schedule.run_created").map((d) => d.overRoomKept), [[KEY43], [KEY43]]);
  // an old client's fire-limit answer (a build from before 2026-11-20) is still read and stored as it was
  first(four);
  // the fire limit's own answer: x00000003 transferred to 95-703 B and kept locked there; the run keeps the list, and
  // the row's lock origin is the fire limit's
  const fired = rows.map((r) => (r[0] === "x00000003" && r[1] === "95-703" ? [r[0], r[1], "95-703 B", true] : r));
  const fire = { andrewId: "x00000003", course: "95-703", from: "95-703 A", to: "95-703 B", room: "HBH 1002", seats: 3, days: "MW", start: 540, end: 620, mini: "F" };
  const wrong = await createRun({ kind: "engine", baseRunId: null, source: null, assignments: fired, fireLimit: [{ ...fire, to: "95-703 C" }] });
  assert.equal(wrong.status, 400, wrong.text);
  assert.match(wrong.json.error, /fireLimit\[0\] doesn't match this run's rows: x00000003 must be locked in 95-703 C/);
  const master = await createRun({ kind: "engine", baseRunId: null, source: null, assignments: fired, fireLimit: [fire] });
  assert.equal(master.status, 201, master.text);
  const stored = env.db.read(`terms/t1/runs/${master.json.run.id}`);
  // Codex review (#144): kept gzipped on the run document (thousands of records stay inside Firestore's 1 MiB limit);
  // the run answered (and every page, through toRun) reads them as a list
  const kept = [{ ...fire, avoidIf: false, friday: false, instead: null }];
  assert.deepEqual(JSON.parse(gunzipSync(stored.fireLimitGz).toString("utf8")), kept);
  assert.equal(stored.fireLimit, undefined, "never the plain list on the document");
  assert.deepEqual(master.json.run.fireLimit, kept);
  // the run itself carries them; the run listing (History) leaves them out (review of #144: thousands per run)
  const store = await import("./store.ts");
  assert.deepEqual((await store.getRun("t1", master.json.run.id)).fireLimit, kept);
  assert.equal((await store.listRuns("t1")).find((r) => r.id === master.json.run.id).fireLimit, undefined);
  const v1 = env.db.read(`terms/t1/runs/${master.json.run.id}/versions/${stored.headVersionId}`);
  assert.equal(v1.lockOrigins["x00000003|95-703"], "fire");
  assert.equal((await createRun({ kind: "reimport", baseRunId: master.json.run.id, source: null, assignments: fired, fireLimit: [fire], reimport: { filename: "x.xlsx", applied: 0, rejected: 0 } })).status, 400, "an engine run's only");
  // one more on top of the Master rows is the build's own, and refused (re-pinned 2026-11-20: "3 before", was "0
  // before": the three locked Master rows in the room are kept rows now)
  const more = fired.map((r) => (r[0] === "x00000004" && r[1] === "95-703" ? [r[0], r[1], "95-703 A", false] : r));
  const refused = await createRun({ kind: "engine", baseRunId: master.json.run.id, source: null, assignments: more });
  assert.equal(refused.status, 400, refused.text);
  assert.match(refused.json.error, /^This build would put more students in a room than it has seats at the same moment: HBH 1002 · 95-703 A, 4 \/ 3 seats \(3 before\)/);
});

// PR 4b-1 (re-pinned): a meeting in another room than the files' passed when the room had known seats (where the
// engine's own move landed); the engine no longer moves rooms, so it passes only as one of Erin's decisions, recorded on
// the run from the term's own copy (never the browser's), and a restore of it is held to that record.
const MOVE_A = { id: "95-703 A|MW|540|620|F|HBH1002", section: "95-703 A", days: "MW", start: 540, end: 620, mini: "F", fromRoom: "HBH 1002", toRoom: "HBH 2000", acceptedBy: "erin@example.edu", acceptedAt: "2026-11-11T12:00:00.000Z" };
const MOVE_3000 = { ...MOVE_A, toRoom: "HBH 3000" };

test("a build's derived dataset is held to the term's rooms: a decided room move passes, an undecided one, invented seats or moved times are refused", async () => {
  fresh({ seats: 3 });
  const ds1 = ungz(env.db.read("terms/t1/datasets/ds1").blob);
  ds1.rooms = [{ room: "HBH 2000", seats: 5 }]; // the Room capacity sheet's row for a room no section uses
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds1) });
  const derived = (id, edit) => {
    const ds = JSON.parse(JSON.stringify(ds1));
    edit(ds.sections.find((x) => x.course === "95-703" && x.section === "A"));
    env.seed(`terms/t1/datasets/${id}`, { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds), derived: true, baseDatasetId: "ds1" });
  };
  // 95-703 A's meeting in HBH 2000 (5 seats): four fit there, but nobody decided it (the engine's own move, before)
  derived("dsMoved", (a) => { a.meetings[0] = { ...a.meetings[0], room: "HBH 2000", roomCapacity: 5 }; a.room = "HBH 2000"; a.roomCapacity = 5; });
  const undecided = await createRun({ kind: "engine", baseRunId: "r1", source: null, datasetId: "dsMoved", assignments: withA("x00000003") });
  assert.equal(undecided.status, 400, undecided.text);
  assert.equal(undecided.json.error, "This run's rooms don't match the term's: 95-703 A meets in HBH 2000 in this run but in HBH 1002 in the uploaded files, and no room decision this run was built on, nor the room saved for it on the Rooms page, puts it there. Build again.");
  // a browser naming a decision the term doesn't hold, or one sending roomMoves, gets nothing past the gate
  const unknown = await createRun({ kind: "engine", baseRunId: "r1", source: null, datasetId: "dsMoved", assignments: withA("x00000003"), roomDecisions: [MOVE_A.id] });
  assert.equal(unknown.status, 409, unknown.text);
  const legacy = { section: "95-703 A", meeting: 0, days: "MW", start: 540, end: 620, mini: "F", fromRoom: "HBH 1002", fromSeats: 3, toRoom: "HBH 2000", toSeats: 5, seatsNeeded: 4, students: 4, with: [], stage: "before", why: "moved" };
  const claimed = await createRun({ kind: "engine", baseRunId: "r1", source: null, datasetId: "dsMoved", assignments: withA("x00000003"), roomMoves: [legacy] });
  assert.equal(claimed.status, 400, "roomMoves from a browser never count: the legacy allowance is a restore's only");
  // Erin's decision on the term: the run is saved, with the term's own copy as its record
  env.seed("terms/t1", { ...env.db.read("terms/t1"), roomDecisions: { [MOVE_A.id]: MOVE_A } });
  const moved = await createRun({ kind: "engine", baseRunId: "r1", source: null, datasetId: "dsMoved", assignments: withA("x00000003"), roomDecisions: [MOVE_A.id], roomMoves: [legacy] });
  assert.equal(moved.status, 201, moved.text);
  const stored = env.db.read(`terms/t1/runs/${moved.json.run.id}`);
  assert.deepEqual(stored.roomDecisions, [MOVE_A]);
  assert.equal(stored.roomMoves, undefined, "a browser's roomMoves are never stored");
  // the page claims HBH 1002 has 10 seats
  derived("dsSeats", (a) => { a.roomCapacity = 10; });
  const seats = await createRun({ kind: "engine", baseRunId: moved.json.run.id, source: null, datasetId: "dsSeats", assignments: withA("x00000003") });
  assert.equal(seats.status, 400, seats.text);
  assert.equal(seats.json.error, "This run's rooms don't match the term's: HBH 1002 has 3 seats in the term's files and on the Rooms page, not 10. Build again.");
  // or a room nobody knows, or a moved time
  derived("dsNowhere", (a) => { a.room = "HBH 9999"; a.roomCapacity = 400; });
  const nowhere = await createRun({ kind: "engine", baseRunId: moved.json.run.id, source: null, datasetId: "dsNowhere", assignments: withA("x00000003") });
  assert.equal(nowhere.status, 400, nowhere.text);
  assert.match(nowhere.json.error, /95-703 A meets in HBH 9999 in this run but in HBH 1002 in the uploaded files/);
  derived("dsTime", (a) => { a.meetings[0] = { ...a.meetings[0], start: 600, end: 680 }; });
  const time = await createRun({ kind: "engine", baseRunId: moved.json.run.id, source: null, datasetId: "dsTime", assignments: fx.assignments() });
  assert.equal(time.status, 400, time.text);
  assert.match(time.json.error, /95-703 A's meeting times or prior enrollment differ from the uploaded files/);
  assert.equal(env.db.read("terms/t1").headRunId, moved.json.run.id);
});

// PR 2 review: the room check of a derived dataset (run-rooms.ts) refused every real Set B build, let a section's room
// be swapped for a placeholder or an unknown room (out of every room pool, so past the gate), read the files' seats
// over a lower Rooms page capacity, and was skipped for a reimport.
test("a derived dataset's rooms: a placeholder room with seats passes; a room dropped to TBA or an unknown room is refused, a saved section room is not", async () => {
  fresh({ seats: 3 });
  const ds1 = ungz(env.db.read("terms/t1/datasets/ds1").blob);
  // Set B's 94-879 D2: "CMU REMOTE" with 99 seats in the files. A placeholder never pools, so its seats are no room's.
  Object.assign(ds1.sections.find((x) => x.course === "93-801"), { room: "CMU REMOTE", roomCapacity: 99 });
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds1) });
  const derived = (id, edit) => {
    const ds = JSON.parse(JSON.stringify(ds1));
    edit(ds.sections.find((x) => x.course === "95-703" && x.section === "A"));
    env.seed(`terms/t1/datasets/${id}`, { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds), derived: true, baseDatasetId: "ds1" });
  };
  derived("dsSame", () => {}); // a course pick changed something else: the rooms are the files' own
  const same = await createRun({ kind: "engine", baseRunId: "r1", source: null, datasetId: "dsSame", assignments: fx.assignments() });
  assert.equal(same.status, 201, same.text);
  const headRun = same.json.run.id;
  // 95-703 A sent to TBA, or to a room nobody knows with no seats: it would join no room pool and pass the gate at 4 / 3
  for (const room of ["TBA", "HBH 9999"]) {
    derived(`ds${room.length}`, (a) => { a.room = room; delete a.roomCapacity; });
    const out = await createRun({ kind: "engine", baseRunId: headRun, source: null, datasetId: `ds${room.length}`, assignments: withA("x00000003") });
    assert.equal(out.status, 400, out.text);
    assert.equal(out.json.error, `This run's rooms don't match the term's: 95-703 A meets in ${room} in this run but in HBH 1002 in the uploaded files, and no room decision this run was built on, nor the room saved for it on the Rooms page, puts it there. Build again.`);
  }
  assert.equal(env.db.read("terms/t1").headRunId, headRun, "no new run");
  // the same TBA saved for the section on the Rooms page is the term's own decision (withSectionRoom): it passes
  env.seed("terms/t1", { ...env.db.read("terms/t1"), sectionRoom: { "95-703 A": { room: "TBA", updatedBy: fx.ERIN, updatedAt: "2026-11-10" } } });
  const saved = await createRun({ kind: "engine", baseRunId: headRun, source: null, datasetId: "ds3", assignments: fx.assignments() });
  assert.equal(saved.status, 201, saved.text);
});

test("PR #139 MEDIUM: after a lowered cap, a restore that fits succeeds and one that doesn't is refused", async () => {
  // derived run stored at the files' 6 seats with 3 in HBH 1002. A Rooms lowering to 4 still fits; to 2 does not.
  // Claimed seats are compared to the files (caps only raise), so the 4-seat restore is not "has 4 not 6. Build again."
  fresh({ seats: 6 });
  const ds1 = ungz(env.db.read("terms/t1/datasets/ds1").blob);
  const ds = JSON.parse(JSON.stringify(ds1));
  ds.sections.find((x) => x.course === "95-703" && x.section === "A").roomCapacity = 6;
  env.seed("terms/t1/datasets/dsDerived", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds), derived: true, baseDatasetId: "ds1" });
  const built = await createRun({ kind: "engine", baseRunId: "r1", source: null, datasetId: "dsDerived", assignments: fx.assignments() });
  assert.equal(built.status, 201, built.text);
  const runId = built.json.run.id;
  const fewer = fx.assignments().map((r) => (r[0] === "x00000101" && r[1] === "95-703" ? [r[0], r[1], "95-703 B", false] : r));
  const off = await createRun({ kind: "engine", baseRunId: runId, source: null, assignments: fewer });
  assert.equal(off.status, 201, off.text);
  env.seed("workspaces/ws1", { ...env.db.read("workspaces/ws1"), roomCaps: { HBH1002: { room: "HBH 1002", seats: 2, updatedBy: fx.ERIN, updatedAt: "2026-11-17" } } });
  // 2026-11-20 (re-pinned once; refused before): the restore that does not fit is asked with the seats now in the key
  const refused = await fx.call(restoreRoute, "POST", { email: fx.ERIN, params: { termId: "t1", runId }, body: { baseRunId: off.json.run.id } }, env);
  assert.equal(refused.status, 400, refused.text);
  assert.deepEqual(refused.json, {
    error: "HBH 1002 would have 3 students at the same moment and it has 2 seats, 1 over (95-703 A). Restore anyway?",
    code: "over_room",
    pushed: ["HBH 1002 · 95-703 A 3/2"],
  });
  assert.equal(env.db.read("terms/t1").headRunId, off.json.run.id, "no new run");
  const yes = await fx.call(restoreRoute, "POST", { email: fx.ERIN, params: { termId: "t1", runId }, body: { baseRunId: off.json.run.id, confirmOverRoom: refused.json.pushed } }, env);
  assert.equal(yes.status, 201, yes.text);
  assert.deepEqual(chainOf("schedule.restore").map((d) => d.overRoomConfirmed), [["HBH 1002 · 95-703 A 3/2"]]);
  assert.deepEqual(auditOf("restore").map((m) => m.overRoomConfirmed), [["HBH 1002 · 95-703 A 3/2"]]);
  // no confirm raised the room: the new run's dataset is the restored run's, and the room still reads 3 in 2 seats
  assert.equal(env.db.read(`terms/t1/runs/${yes.json.run.id}`).datasetId, "dsDerived");
  const off2 = await createRun({ kind: "engine", baseRunId: yes.json.run.id, source: null, assignments: fewer.map((r) => (r[0] === "x00000002" && r[1] === "95-703" ? [r[0], r[1], "95-703 B", false] : r)) });
  assert.equal(off2.status, 201, off2.text);
  env.seed("workspaces/ws1", { ...env.db.read("workspaces/ws1"), roomCaps: { HBH1002: { room: "HBH 1002", seats: 4, updatedBy: fx.ERIN, updatedAt: "2026-11-17" } } });
  const fits = await fx.call(restoreRoute, "POST", { email: fx.ERIN, params: { termId: "t1", runId }, body: { baseRunId: off2.json.run.id } }, env);
  assert.equal(fits.status, 201, fits.text);
  assert.equal(chainOf("schedule.restore").at(-1).overRoomConfirmed, undefined, "the one that fits is not asked and records nothing");
});

// 2026-11-19 (review of #141, LOW 1): the dataset check and the occupancy check of a restore share one read of the
// workspace (its saved capacities and sheet), taken inside the transaction.
test("PR #141 LOW 1: a restore reads the workspace once per transaction, on a derived dataset too", async () => {
  fresh({ seats: 6 });
  const ds = JSON.parse(JSON.stringify(ungz(env.db.read("terms/t1/datasets/ds1").blob)));
  env.seed("terms/t1/datasets/dsDerived", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds), derived: true, baseDatasetId: "ds1" });
  const built = await createRun({ kind: "engine", baseRunId: "r1", source: null, datasetId: "dsDerived", assignments: fx.assignments() });
  assert.equal(built.status, 201, built.text);
  /** How many times one restore reads workspaces/ws1 through its transaction (`tx.get`). */
  const workspaceReads = async (runId, baseRunId) => {
    const db = env.db;
    const real = db.runTransaction;
    let reads = 0;
    db.runTransaction = function (fn) {
      return real.call(this, (tx) => {
        const get = tx.get.bind(tx);
        tx.get = (ref) => {
          if (ref.path === "workspaces/ws1") reads += 1;
          return get(ref);
        };
        return fn(tx);
      });
    };
    try {
      const back = await fx.call(restoreRoute, "POST", { email: fx.ERIN, params: { termId: "t1", runId }, body: { baseRunId } }, env);
      assert.equal(back.status, 201, back.text);
      return { reads, head: back.json.run.id };
    } finally {
      db.runTransaction = real;
    }
  };
  // the derived run (the dataset check reads the saved capacities, the occupancy check the seats now)
  const derived = await workspaceReads(built.json.run.id, built.json.run.id);
  assert.equal(derived.reads, 1, "a derived run");
  // r1 is on the uploaded files: only the occupancy check needs the workspace
  const uploaded = await workspaceReads("r1", derived.head);
  assert.equal(uploaded.reads, 1, "a run on the uploaded files");
});

test("PR #154 follow-up: a run built on a raised cap restores after the cap is lowered or cleared, while its rows fit", async () => {
  // files 6, cap 8 at the build: the run stored 8 for HBH 1002, with 3 students there. Lowering the cap to 7 or
  // clearing it (back to the files' 6) still fits 3; a cap of 2 does not, and is refused by occupancy, not the claim.
  fresh({ seats: 6 });
  const caps = (seats) => env.seed("workspaces/ws1", { ...env.db.read("workspaces/ws1"), roomCaps: seats === null ? {} : { HBH1002: { room: "HBH 1002", seats, updatedBy: fx.ERIN, updatedAt: "2026-11-17" } } });
  caps(8);
  const ds = JSON.parse(JSON.stringify(ungz(env.db.read("terms/t1/datasets/ds1").blob)));
  ds.sections.find((x) => x.course === "95-703" && x.section === "A").roomCapacity = 8;
  env.seed("terms/t1/datasets/dsRaised", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds), derived: true, baseDatasetId: "ds1" });
  const built = await createRun({ kind: "engine", baseRunId: "r1", source: null, datasetId: "dsRaised", assignments: fx.assignments() });
  assert.equal(built.status, 201, built.text);
  const runId = built.json.run.id;
  let headId = runId;
  const offRun = async () => {
    const fewer = fx.assignments().map((r) => (r[0] === "x00000101" && r[1] === "95-703" ? [r[0], r[1], "95-703 B", false] : r));
    const off = await createRun({ kind: "engine", baseRunId: headId, source: null, assignments: fewer });
    assert.equal(off.status, 201, off.text);
    headId = off.json.run.id;
  };
  const restore = (extra = {}) => fx.call(restoreRoute, "POST", { email: fx.ERIN, params: { termId: "t1", runId }, body: { baseRunId: headId, ...extra } }, env);
  await offRun();
  caps(2);
  // 2026-11-20 (re-pinned once; refused before): asked by occupancy with the seats now, saved once named, recorded
  const refused = await restore();
  assert.equal(refused.status, 400, refused.text);
  assert.equal(refused.json.code, "over_room");
  assert.deepEqual(refused.json.pushed, ["HBH 1002 · 95-703 A 3/2"]);
  assert.match(refused.json.error, /^HBH 1002 would have 3 students at the same moment and it has 2 seats, 1 over \(95-703 A\)\. Restore anyway\?$/);
  const yes = await restore({ confirmOverRoom: refused.json.pushed });
  assert.equal(yes.status, 201, yes.text);
  assert.deepEqual(chainOf("schedule.restore").map((d) => d.overRoomConfirmed), [["HBH 1002 · 95-703 A 3/2"]]);
  headId = yes.json.run.id;
  caps(7);
  await offRun();
  for (const seats of [7, null]) {
    caps(seats);
    const back = await restore();
    assert.equal(back.status, 201, `cap ${seats}: ${back.text}`);
    headId = back.json.run.id;
    await offRun();
  }
});

test("PR #154 follow-up: an engine run on the uploaded dataset is held to a cap lowered since the page read it", async () => {
  // the uploaded (non-derived) dataset is never checked by checkRunRooms; HBH 1002 has 5 seats in the files and 3
  // students. A Rooms lowering to 2 that the build did not see is refused at the commit, not saved past the room.
  fresh({ seats: 5 });
  env.seed("workspaces/ws1", { ...env.db.read("workspaces/ws1"), roomCaps: { HBH1002: { room: "HBH 1002", seats: 2, updatedBy: fx.ERIN, updatedAt: "2026-11-17" } } });
  const refused = await createRun({ kind: "engine", baseRunId: "r1", source: null, assignments: fx.assignments() });
  assert.equal(refused.status, 400, refused.text);
  assert.equal(refused.json.code, "over_room");
  assert.match(refused.json.error, /3 \/ 2 seats/);
  assert.equal(env.db.read("terms/t1").headRunId, "r1", "no new run");
  env.seed("workspaces/ws1", { ...env.db.read("workspaces/ws1"), roomCaps: { HBH1002: { room: "HBH 1002", seats: 3, updatedBy: fx.ERIN, updatedAt: "2026-11-17" } } });
  const fits = await createRun({ kind: "engine", baseRunId: "r1", source: null, assignments: fx.assignments() });
  assert.equal(fits.status, 201, fits.text);
});

test("PR #139 LOW 1: a run names only programs in the dataset", async () => {
  fresh({ seats: 5 });
  const nope = await createRun({ kind: "engine", baseRunId: "r1", source: null, programs: ["NOPE"], assignments: fx.assignments() });
  assert.equal(nope.status, 400, nope.text);
  assert.match(nope.json.error, /no program NOPE/);
  const mam = await createRun({ kind: "engine", baseRunId: "r1", source: null, programs: ["MAM"], assignments: fx.assignments() });
  assert.equal(mam.status, 201, mam.text);
});

test("PR #139 LOW 3: a reimport is held to the seats in effect now", async () => {
  fresh({ seats: 5 });
  env.seed("workspaces/ws1", { ...env.db.read("workspaces/ws1"), roomCaps: { HBH1002: { room: "HBH 1002", seats: 3, updatedBy: fx.ERIN, updatedAt: "2026-11-17" } } });
  const reimport = { filename: "schedule.xlsx", applied: 1, rejected: 0 };
  const past = await createRun({ kind: "reimport", baseRunId: "r1", source: { runId: "r1", versionId: "v1" }, assignments: withA("x00000003"), reimport });
  assert.equal(past.status, 400, past.text);
  assert.equal(past.json.code, "over_room");
  assert.match(past.json.error, /4 \/ 3 seats/);
});

test("PR #139 LOW 5: a run built with the old switch on is asked the ordinary room question after a later lowering", async () => {
  // 3 students in a 5-seat room, switch on. A later lowering to 2 is an ordinary over_room question, not the switch.
  fresh({ seats: 5 });
  const r1doc = env.db.read("terms/t1/runs/r1");
  env.seed("terms/t1/runs/r1", { ...r1doc, settings: { ...r1doc.settings, allowOverCapacity: true } });
  const fewer = fx.assignments().map((r) => (r[0] === "x00000101" && r[1] === "95-703" ? [r[0], r[1], "95-703 B", false] : r));
  const off = await createRun({ kind: "engine", baseRunId: "r1", source: null, assignments: fewer });
  assert.equal(off.status, 201, off.text);
  env.seed("workspaces/ws1", { ...env.db.read("workspaces/ws1"), roomCaps: { HBH1002: { room: "HBH 1002", seats: 2, updatedBy: fx.ERIN, updatedAt: "2026-11-17" } } });
  const restored = await fx.call(restoreRoute, "POST", { email: fx.ERIN, params: r1, body: { baseRunId: off.json.run.id, fromVersionId: "v1" } }, env);
  // 2026-11-20 (re-pinned once): the ordinary question, as for any run, and saved once the room is confirmed
  assert.equal(restored.status, 400, restored.text);
  assert.deepEqual(restored.json, {
    error: "HBH 1002 would have 3 students at the same moment and it has 2 seats, 1 over (95-703 A). Restore anyway?",
    code: "over_room",
    pushed: ["HBH 1002 · 95-703 A 3/2"],
  });
  assert.doesNotMatch(restored.json.error, /Allow seats over the max/);
  const yes = await fx.call(restoreRoute, "POST", { email: fx.ERIN, params: r1, body: { baseRunId: off.json.run.id, fromVersionId: "v1", confirmOverRoom: restored.json.pushed } }, env);
  assert.equal(yes.status, 201, yes.text);
  assert.deepEqual(auditOf("restore").map((m) => m.overRoomConfirmed), [["HBH 1002 · 95-703 A 3/2"]]);
});

test("a derived dataset's seats: a capacity saved on the Rooms page replaces the files' number, lower too", async () => {
  fresh({ seats: 5 });
  env.seed("workspaces/ws1", { ...env.db.read("workspaces/ws1"), roomCaps: { HBH1002: { room: "HBH 1002", seats: 3, updatedBy: fx.ERIN, updatedAt: "2026-11-10" } } });
  const ds1 = ungz(env.db.read("terms/t1/datasets/ds1").blob);
  const derived = (id, seats) => {
    const ds = JSON.parse(JSON.stringify(ds1));
    ds.sections.find((x) => x.course === "95-703" && x.section === "A").roomCapacity = seats;
    env.seed(`terms/t1/datasets/${id}`, { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds), derived: true, baseDatasetId: "ds1" });
  };
  derived("dsFiles", 5); // the files' 5, not the Rooms page's 3
  const files = await createRun({ kind: "engine", baseRunId: "r1", source: null, datasetId: "dsFiles", assignments: fx.assignments() });
  assert.equal(files.status, 400, files.text);
  assert.equal(files.json.error, "This run's rooms don't match the term's: HBH 1002 has 3 seats in the term's files and on the Rooms page, not 5. Build again.");
  derived("dsCap", 3);
  const cap = await createRun({ kind: "engine", baseRunId: "r1", source: null, datasetId: "dsCap", assignments: fx.assignments() });
  assert.equal(cap.status, 201, cap.text);
});

test("PR #153 MEDIUM: a decided build into a room only another term's workbook names is accepted, and a restore of it too", async () => {
  fresh({ seats: 5 });
  const ds1 = ungz(env.db.read("terms/t1/datasets/ds1").blob);
  env.seed("workspaces/ws1", {
    ...env.db.read("workspaces/ws1"),
    roomSheet: {
      rooms: [{ room: "HBH 3000", seats: 30 }],
      filename: "t2.xlsx",
      termId: "t2",
      termName: "Fall 2026",
      datasetId: "ds2",
      uploadedBy: fx.ERIN,
      uploadedAt: "2026-11-10T15:00:00.000Z",
    },
  });
  const ds = JSON.parse(JSON.stringify(ds1));
  const a = ds.sections.find((x) => x.course === "95-703" && x.section === "A");
  a.meetings[0] = { ...a.meetings[0], room: "HBH 3000", roomCapacity: 30 };
  Object.assign(a, { room: "HBH 3000", roomCapacity: 30 });
  ds.rooms = [{ room: "HBH 3000", seats: 30 }];
  env.seed("terms/t1/datasets/dsMoved", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds), derived: true, baseDatasetId: "ds1" });
  env.seed("terms/t1", { ...env.db.read("terms/t1"), roomDecisions: { [MOVE_3000.id]: MOVE_3000 } });
  const moved = await createRun({ kind: "engine", baseRunId: "r1", source: null, datasetId: "dsMoved", assignments: withA("x00000003"), roomDecisions: [MOVE_3000.id] });
  assert.equal(moved.status, 201, moved.text);
  const restored = await fx.call(restoreRoute, "POST", { email: fx.ERIN, params: { termId: "t1", runId: moved.json.run.id }, body: { baseRunId: moved.json.run.id } }, env);
  assert.equal(restored.status, 201, restored.text);
});

test("a reimport's dataset is held to the term's rooms too", async () => {
  fresh({ seats: 3 });
  const ds1 = ungz(env.db.read("terms/t1/datasets/ds1").blob);
  ds1.sections.find((x) => x.course === "95-703" && x.section === "A").roomCapacity = 80;
  env.seed("terms/t1/datasets/dsBig", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds1), derived: true, baseDatasetId: "ds1" });
  const reimport = { filename: "schedule.xlsx", applied: 1, rejected: 0 };
  const out = await createRun({ kind: "reimport", baseRunId: "r1", source: { runId: "r1", versionId: "v1" }, datasetId: "dsBig", assignments: withA("x00000003"), reimport });
  assert.equal(out.status, 400, out.text);
  assert.equal(out.json.error, "This run's rooms don't match the term's: HBH 1002 has 3 seats in the term's files and on the Rooms page, not 80. Build again.");
  assert.equal(env.db.read("terms/t1").headRunId, "r1");
});

test("a build's room baseline is what the engine keeps: an old head's unlocked rows past a room are not grandfathered, its locked rows are", async () => {
  // PR 2 review: the head (built with the old switch) seats every 95-703 student in A's 3-seat room, unlocked. A
  // rebuild of every program that re-sends those rows is not the engine's: it re-places the unlocked rows of the
  // students it covers, within the room.
  const all = fx.assignments().map((r) => (r[1] === "95-703" ? [r[0], r[1], "95-703 A", false] : r)).filter((r) => r[0] !== "x00000102" || r[1] !== "95-703");
  fresh({ seats: 3, rows: all }); // x00000001-4 (BIDA) and x00000101 (MAM): 5 / 3
  const every = await createRun({ kind: "engine", baseRunId: "r1", source: null, assignments: all });
  assert.equal(every.status, 400, every.text);
  assert.equal(every.json.code, "over_room");
  assert.match(every.json.error, /HBH 1002 · 95-703 A, 5 \/ 3 seats \(0 before\)/);
  // a build of MAM only keeps the BIDA rows as they are (outside its programs, engine.py `kept`): those four were
  // already there, and moving MAM's student out adds nobody
  const mam = await createRun({ kind: "engine", baseRunId: "r1", source: null, programs: ["MAM"],
    assignments: all.map((r) => (r[0] === "x00000101" && r[1] === "95-703" ? [r[0], r[1], "95-703 B", false] : r)) });
  assert.equal(mam.status, 201, mam.text);  // 2026-11-20: a page sending those rows LOCKED does not make them kept rows: the stored head has them unlocked
  const lockedAll = all.map((r) => (r[1] === "95-703" ? [r[0], r[1], r[2], true] : r));
  fresh({ seats: 3, rows: all });
  const sent = await createRun({ kind: "engine", baseRunId: "r1", source: null, assignments: lockedAll });
  assert.equal(sent.status, 400, sent.text);
  assert.match(sent.json.error, /HBH 1002 · 95-703 A, 5 \/ 3 seats \(0 before\)/);
  // 2026-11-20, later (the owner: past a room only the Master sheet's own placements and rows saved with the room
  // confirmed are kept): the same rows LOCKED in the stored head, with no room confirm on file, are hand locks the
  // engine's fire limit moves out of the full room, so a build that kept all five is refused
  fresh({ seats: 3, rows: lockedAll });
  const handLocks = await createRun({ kind: "engine", baseRunId: "r1", source: null, assignments: lockedAll });
  assert.equal(handLocks.status, 400, handLocks.text);
  assert.match(handLocks.json.error, /HBH 1002 · 95-703 A, 5 \/ 3 seats \(0 before\)/);
  // saved with the room confirmed (the head version's roomConfirmedAt names each one at 95-703 A): the rebuild keeps
  // all five, the room stays counted, the run records it, and its first version carries the marker
  const confirmedAt = Object.fromEntries(lockedAll.filter((r) => r[2] === "95-703 A").map((r) => [`${r[0]}|${r[1]}`, r[2]]));
  const withMarker = () => {
    fresh({ seats: 3, rows: lockedAll });
    env.seed("terms/t1/runs/r1/versions/v1", { ...env.db.read("terms/t1/runs/r1/versions/v1"), roomConfirmedAt: confirmedAt });
  };
  withMarker();
  const keptAll = await createRun({ kind: "engine", baseRunId: "r1", source: null, assignments: lockedAll });
  assert.equal(keptAll.status, 201, keptAll.text);
  assert.deepEqual(chainOf("schedule.run_created").map((d) => d.overRoomKept), [["HBH 1002 · 95-703 A 5/3"]]);
  assert.deepEqual(roomsOver(`terms/t1/runs/${keptAll.json.run.id}/versions/${keptAll.json.version.id}`), [["HBH 1002 · 95-703 A", 5, 3]]);
  assert.deepEqual(env.db.read(`terms/t1/runs/${keptAll.json.run.id}/versions/${keptAll.json.version.id}`).roomConfirmedAt, confirmedAt);
  // one of them unlocked in what the page sends is the build's to place again, so it is not part of the baseline
  withMarker();
  const oneLoose = await createRun({ kind: "engine", baseRunId: "r1", source: null, assignments: lockedAll.map((r) => (r[0] === "x00000004" && r[1] === "95-703" ? [r[0], r[1], r[2], false] : r)) });
  assert.equal(oneLoose.status, 400, oneLoose.text);
  assert.match(oneLoose.json.error, /HBH 1002 · 95-703 A, 5 \/ 3 seats \(4 before\)/);
});

test("a reimport never newly places a student into a course they are exempt from; a row the source already had stays", async () => {
  // 2026-11-10 (PR 2; review item 6)
  fresh({ exemptions: { x00000003: ["95-891"], x00000001: ["95-891"] } });
  const reimport = { filename: "schedule.xlsx", applied: 1, rejected: 0 };
  const added = [...fx.assignments(), ["x00000003", "95-891", "95-891 A", true]];
  const res = await createRun({ kind: "reimport", baseRunId: "r1", source: { runId: "r1", versionId: "v1" }, assignments: added,
    unplaced: fx.unplaced().filter((u) => u[0] !== "x00000003"), reimport });
  assert.equal(res.status, 400, res.text);
  assert.equal(res.json.error, "x00000003 is exempt from 95-891 this term, so it can't be placed there. Remove the exemption on Upload first.");
  assert.equal(env.db.read("terms/t1").headRunId, "r1");
  // x00000001's 95-891 A is in the source already (a Master row in an exempt course): the same rows are saved
  const same = await createRun({ kind: "reimport", baseRunId: "r1", source: { runId: "r1", versionId: "v1" }, assignments: fx.assignments(), reimport });
  assert.equal(same.status, 201, same.text);
});

// 2026-11-20 (re-pinned once; the room refused the save before): the room's question comes first, then the Master
// sheet's, and the save goes through once both are confirmed, each in its own field.
test("a save past a room that also moves a Master-sheet placement: the room is asked first, then the Master sheet, then saved with both", async () => {
  const rows = fx.assignments().map((r) => (r[0] === "x00000003" && r[1] === "95-703" ? [r[0], r[1], r[2], true] : r));
  fresh({ seats: 3, rows, master: [["x00000003", "95-703", "95-703 B"]] });
  assertAsked(await move("v1", "x00000003", "95-703 A"), "Save anyway?", "the room first: no 'Move it anyway?' about a save the room may still stop");
  // the Master pair and the section's max confirmed, the room not: still the room's question
  assertAsked(await move("v1", "x00000003", "95-703 A", { confirmMasterLocks: ["x00000003|95-703"], confirmOverCapacity: ["95-703 A"] }), "Save anyway?");
  // the room confirmed: now the Master sheet's question
  const master = await move("v1", "x00000003", "95-703 A", { confirmOverRoom: [KEY43] });
  assert.equal(master.status, 400, master.text);
  assert.deepEqual(master.json, {
    error: "This placement came from the Master sheet: x00000003 95-703: 95-703 B → 95-703 A. Move it anyway?",
    code: "master_lock",
    pushed: ["x00000003|95-703"],
  });
  assert.equal(head(), "v1", "nothing written");
  const saved = await move("v1", "x00000003", "95-703 A", { confirmOverRoom: [KEY43], confirmMasterLocks: master.json.pushed });
  assert.equal(saved.status, 201, saved.text);
  assert.deepEqual(chainOf("schedule.move").map((d) => [d.overRoomConfirmed, d.masterLocksConfirmed]), [[[KEY43], ["x00000003 95-703: 95-703 B → 95-703 A"]]]);
});

test("an advisor's direct edit moves a Master-sheet placement without a question, records it as confirmed by the act, and its lock as the advisor's", async () => {
  const rows = fx.assignments().map((r) => (r[0] === "x00000003" && r[1] === "95-703" ? [r[0], r[1], r[2], true] : r));
  fresh({ rows, master: [["x00000003", "95-703", "95-703 B"]] });
  const EDIE = "edie@school.edu";
  env.seed(`access/${EDIE}`, fx.advisorDoc(["BIDA"], { access: "edit", download: true, name: "Edie Advisor" }));
  forgetNoAccess(EDIE);
  const changes = await import(new URL("../app/api/advisor/terms/[termId]/changes/route.ts", import.meta.url).href);
  const r = await fx.call(changes, "POST", { email: EDIE, params: { termId: "t1" }, body: { reason: "moves to the afternoon", baseVersionId: head(), student: "x00000003", course: "95-703", to: "95-703 C" } }, env);
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(versionOf(head()).lockOrigins, { "x00000003|95-703": "advisor" });
  const details = env.db.list("audit_chain").map((d) => d.data ?? d).map((e) => e.details).find((d) => d?.masterLocksConfirmed);
  assert.deepEqual(details?.masterLocksConfirmed, ["x00000003 95-703: 95-703 B → 95-703 C"]);
});

test("lock origins are carried: an undo and a restore copy theirs, Restore run keeps the run's Master locks and the version's origins", async () => {
  const rows = fx.assignments().map((r) => (r[0] === "x00000003" && r[1] === "95-703" ? [r[0], r[1], r[2], true] : r));
  fresh({ rows, master: [["x00000001", "95-703", "95-703 A"]] });
  env.seed("terms/t1/runs/r1/versions/v1", { ...versionOf("v1"), lockOrigins: { "x00000003|95-703": "rebuild" } });
  const moved = await move("v1", "x00000102", "95-703 C");
  assert.equal(moved.status, 201, moved.text);
  const movedId = head();
  assert.deepEqual(versionOf(movedId).lockOrigins, { "x00000003|95-703": "rebuild", "x00000102|95-703": "hand" }, "a lock left where it was keeps its origin");
  const undo = await fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "undo", baseVersionId: head() } }, env);
  assert.equal(undo.status, 201, undo.text);
  assert.deepEqual(versionOf(head()).lockOrigins, { "x00000003|95-703": "rebuild" }, "the undo copies v1's");
  const restore = await fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "restore", baseVersionId: head(), fromVersionId: movedId } }, env);
  assert.equal(restore.status, 201, restore.text);
  assert.deepEqual(versionOf(head()).lockOrigins, { "x00000003|95-703": "rebuild", "x00000102|95-703": "hand" }, "the restore copies the version it restores");
  const asRun = await fx.call(restoreRoute, "POST", { email: fx.ERIN, params: r1, body: { baseRunId: "r1", fromVersionId: "v1" } }, env);
  assert.equal(asRun.status, 201, asRun.text);
  const doc = env.db.read(`terms/t1/runs/${asRun.json.run.id}`);
  assert.deepEqual(ungz(doc.masterLocks), [["x00000001", "95-703", "95-703 A"]]);
  assert.deepEqual(env.db.read(`terms/t1/runs/${asRun.json.run.id}/versions/${doc.headVersionId}`).lockOrigins, { "x00000003|95-703": "rebuild" });
  const run = await fx.call(await import(new URL("../app/api/terms/[termId]/runs/[runId]/route.ts", import.meta.url).href), "GET", { email: fx.ERIN, params: { termId: "t1", runId: asRun.json.run.id } }, env);
  assert.equal(run.status, 200, run.text);
  const page = JSON.stringify(run.json);
  assert.equal(page.includes("\"masterLocked\":true"), true, "the page is told the run has Master locks, never which");
  assert.equal(page.includes("masterLocks\""), false);
});

/** An Ask version written through the store, as Ask's Apply writes one (via "ask", a plan record). */
async function askApply(actions, request = "by Ask") {
  const { createVersion } = await import("./store.ts");
  const user = { uid: `uid-${fx.ED}`, email: fx.ED, role: "editor", advisor: null, advisorExpiredAt: null };
  const term = { id: "t1", ...env.db.read("terms/t1") };
  return (await createVersion(user, term, "r1", { kind: "batch", baseVersionId: head(), reason: `Ask: ${request}`, actions }, { via: "ask", askPlan: { id: "0123456789abcdef", request, intents: [] } })).version;
}

test("an Ask undo puts back a row in an exempt course as History's Undo would, and its locks keep their earlier origin", async () => {
  // x00000004 holds 95-703 B, locked by a rebuild, and is exempt from 95-703 (a Master row in an exempt course)
  const rows = fx.assignments().map((r) => (r[0] === "x00000004" && r[1] === "95-703" ? [r[0], r[1], r[2], true] : r));
  fresh({ rows, exemptions: { x00000004: ["95-703"] } });
  env.seed("terms/t1/runs/r1/versions/v1", { ...versionOf("v1"), lockOrigins: { "x00000004|95-703": "rebuild" } });
  const dropped = await askApply([{ kind: "drop", andrewId: "x00000004", course: "95-703" }]);
  assert.equal(rowsOf(dropped.id).some((r) => r[0] === "x00000004" && r[1] === "95-703"), false);
  const undone = await fx.call(revertRoute, "POST", { email: fx.ED, params: { termId: "t1" }, body: { versionId: dropped.id } }, env);
  assert.equal(undone.status, 201, undone.text);
  assert.deepEqual(rowsOf(head()).find((r) => r[0] === "x00000004" && r[1] === "95-703"), ["x00000004", "95-703", "95-703 B", true]);
  assert.deepEqual(versionOf(head()).lockOrigins, { "x00000004|95-703": "rebuild" }, "not 'ask': the undo put back the rebuild's lock");
});

// PR #139 review (Bugbot): a derived dataset may not drop an uploaded section (a class sharing the room would vanish
// from its moment), and a meeting moved into a room only the Room capacity sheet or the rooms on file seat must carry
// those seats (without them the gate reads the room as unknown and lets it fill).
test("a derived dataset keeps every uploaded section, and a room the sheet seats can't lose its seats", async () => {
  const { runRoomsProblem } = await import("./run-rooms.ts");
  const sec = (section, room, roomCapacity) => ({ course: "95-703", section, title: "x", units: 12, mini: "F", meetings: [{ days: "MW", start: 540, end: 620 }], capacity: 40, enrolled: 0, room, roomCapacity });
  const base = { v: 1, sections: [sec("A", "HBH 1002", 60), sec("B", "HBH 1002", 60)], students: [], programs: [], exemptions: {}, rooms: [{ room: "HBH 2009", seats: 38 }] };
  const copy = () => JSON.parse(JSON.stringify(base));
  assert.equal(runRoomsProblem(copy(), base, [], null), null, "the files' own rooms pass");
  const dropped = copy();
  dropped.sections = dropped.sections.filter((s) => s.section !== "B");
  assert.equal(runRoomsProblem(dropped, base, [], null), "95-703 B is in the uploaded files but not in this run, so the rooms it shares can't be checked.");
  // a decided move into HBH 2009, a room only the rooms on file seat: with its 38 seats it passes; without them it is
  // refused. PR 4b-1 (re-pinned): without a decision in the run's record it is refused whatever its seats (the engine's
  // own move used to pass here); a decision for another meeting time, or into another room, is no decision for it
  const decided = { decisions: [{ section: "95-703 A", days: "MW", start: 540, end: 620, mini: "F", fromRoom: "HBH 1002", toRoom: "HBH 2009" }] };
  const moved = copy();
  Object.assign(moved.sections[0], { room: "HBH 2009", roomCapacity: 38 });
  assert.equal(runRoomsProblem(moved, base, [], null, {}, decided), null);
  assert.match(runRoomsProblem(moved, base, [], null), /^95-703 A meets in HBH 2009 in this run but in HBH 1002 in the uploaded files, and no room decision/);
  assert.match(runRoomsProblem(moved, base, [], null, {}, { decisions: [{ ...decided.decisions[0], start: 541 }] }), /no room decision/);
  assert.match(runRoomsProblem(moved, base, [], null, {}, { decisions: [{ ...decided.decisions[0], toRoom: "HBH 2000" }] }), /no room decision/);
  // a run saved between 2026-11-09 and PR 4b-1 (a restore only): the move its engine made then, by meeting index
  assert.equal(runRoomsProblem(moved, base, [], null, {}, { legacyMoves: [{ section: "95-703 A", meeting: 0, toRoom: "HBH 2009" }] }), null);
  const unseated = copy();
  Object.assign(unseated.sections[0], { room: "HBH 2009" });
  delete unseated.sections[0].roomCapacity;
  assert.equal(runRoomsProblem(unseated, base, [], null, {}, decided), "HBH 2009's seats are missing from this run's sections, so its room can't be checked.");
  // the same with the seats only on the workspace's room sheet
  const bare = { ...copy(), rooms: [] };
  assert.equal(runRoomsProblem(unseated, bare, [], { rooms: [{ room: "HBH 2009", seats: 38 }] }, {}, decided), "HBH 2009's seats are missing from this run's sections, so its room can't be checked.");
  // PR #139 LOW 8: a derived dataset may not raise a section's max above both the files' number and the max saved on
  // Rooms › Sections; a forged or stale derived dataset is still refused.
  const withMax = copy();
  withMax.sections.forEach((s) => { s.maxEnrollment = 40; });
  const baseMax = JSON.parse(JSON.stringify(withMax));
  assert.equal(runRoomsProblem(withMax, baseMax, [], null), null);
  withMax.sections[0].maxEnrollment = 99;
  assert.equal(runRoomsProblem(withMax, baseMax, [], null), "95-703 A's section max is 99 in this run but 40 in the uploaded files and on the Rooms page; a run can't raise a section's max.");
  assert.equal(runRoomsProblem(withMax, baseMax, [], null, {}, { sectionMaxes: { "95-703 A": { max: 99 } } }), null);
  assert.equal(runRoomsProblem(withMax, baseMax, [], null, {}, { sectionMaxes: { "95-703 A": { max: 98 } } }), "95-703 A's section max is 99 in this run but 98 in the uploaded files and on the Rooms page; a run can't raise a section's max.");
  // a stale derived dataset under a higher saved max, or under the files' number when the saved one is lower, passes
  assert.equal(runRoomsProblem(withMax, baseMax, [], null, {}, { sectionMaxes: { "95-703 A": { max: 120 } } }), null);
  withMax.sections[0].maxEnrollment = 40;
  assert.equal(runRoomsProblem(withMax, baseMax, [], null, {}, { sectionMaxes: { "95-703 A": { max: 30 } } }), null);
  // no max in the files and none saved is no limit: a run that sets one only lowers it
  const noMax = JSON.parse(JSON.stringify(baseMax));
  noMax.sections.forEach((s) => { delete s.maxEnrollment; });
  assert.equal(runRoomsProblem(withMax, noMax, [], null), null);
  // a restore is never refused for a section max (the soft fill target; the saved max may have changed since)
  withMax.sections[0].maxEnrollment = 99;
  assert.equal(runRoomsProblem(withMax, baseMax, [], null, {}, { restore: true }), null);
});
test("a derived build accepts the raised section max saved on its term", async () => {
  fresh({});
  const base = ungz(env.db.read("terms/t1/datasets/ds1").blob);
  const derived = JSON.parse(JSON.stringify(base));
  const section = derived.sections.find((s) => s.course === "95-703" && s.section === "A");
  section.maxEnrollment = 4;
  env.seed("terms/t1/datasets/dsMax", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(derived), derived: true, baseDatasetId: "ds1" });
  env.seed("terms/t1", {
    ...env.db.read("terms/t1"),
    sectionMax: { "95-703 A": { max: 4, updatedBy: fx.ERIN, updatedAt: "2026-11-17T00:00:00.000Z" } },
  });
  const built = await createRun({ kind: "engine", baseRunId: "r1", source: null, datasetId: "dsMax", assignments: fx.assignments() });
  assert.equal(built.status, 201, built.text);
  // the saved max cleared later: the run built on it still restores (section max is the soft fill target)
  const t1 = env.db.read("terms/t1");
  delete t1.sectionMax;
  env.seed("terms/t1", t1);
  const back = await fx.call(restoreRoute, "POST", { email: fx.ERIN, params: { termId: "t1", runId: built.json.run.id }, body: { baseRunId: built.json.run.id } }, env);
  assert.equal(back.status, 201, back.text);
});
test("a derived build accepts a section max saved where the files have none", async () => {
  fresh({});
  const base = ungz(env.db.read("terms/t1/datasets/ds1").blob);
  for (const s of base.sections) delete s.maxEnrollment;
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(base) });
  const derived = JSON.parse(JSON.stringify(base));
  derived.sections.find((s) => s.course === "95-703" && s.section === "A").maxEnrollment = 20;
  env.seed("terms/t1/datasets/dsMax", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(derived), derived: true, baseDatasetId: "ds1" });
  env.seed("terms/t1", { ...env.db.read("terms/t1"), sectionMax: { "95-703 A": { max: 20, updatedBy: fx.ERIN, updatedAt: "2026-11-17T00:00:00.000Z" } } });
  const built = await createRun({ kind: "engine", baseRunId: "r1", source: null, datasetId: "dsMax", assignments: fx.assignments() });
  assert.equal(built.status, 201, built.text);
});

test("PR 4b-1: a restore is held to the run's own record of decisions (and a legacy run's own moves), and carries them forward", async () => {
  fresh({ seats: 3 });
  const ds1 = ungz(env.db.read("terms/t1/datasets/ds1").blob);
  ds1.rooms = [{ room: "HBH 2000", seats: 5 }];
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds1) });
  const ds = JSON.parse(JSON.stringify(ds1));
  const a = ds.sections.find((x) => x.course === "95-703" && x.section === "A");
  a.meetings[0] = { ...a.meetings[0], room: "HBH 2000", roomCapacity: 5 };
  Object.assign(a, { room: "HBH 2000", roomCapacity: 5 });
  env.seed("terms/t1/datasets/dsMoved", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds), derived: true, baseDatasetId: "ds1" });
  env.seed("terms/t1", { ...env.db.read("terms/t1"), roomDecisions: { [MOVE_A.id]: MOVE_A } });
  const built = await createRun({ kind: "engine", baseRunId: "r1", source: null, datasetId: "dsMoved", assignments: withA("x00000003"), roomDecisions: [MOVE_A.id] });
  assert.equal(built.status, 201, built.text);
  // Erin revokes the decision afterwards: the run still restores (its record is its own), and the record comes along
  env.seed("terms/t1", { ...env.db.read("terms/t1"), roomDecisions: {} });
  const restored = await fx.call(restoreRoute, "POST", { email: fx.ERIN, params: { termId: "t1", runId: built.json.run.id }, body: { baseRunId: built.json.run.id } }, env);
  assert.equal(restored.status, 201, restored.text);
  assert.deepEqual(env.db.read(`terms/t1/runs/${restored.json.run.id}`).roomDecisions, [MOVE_A]);
  // a run with no record (an old one) on the moved rooms: refused, unless its engine recorded the move (the legacy
  // allowance, a restore only), which comes forward too
  const runId = built.json.run.id;
  const doc = env.db.read(`terms/t1/runs/${runId}`);
  delete doc.roomDecisions;
  env.seed(`terms/t1/runs/${runId}`, doc);
  const head = env.db.read("terms/t1").headRunId;
  const bare = await fx.call(restoreRoute, "POST", { email: fx.ERIN, params: { termId: "t1", runId }, body: { baseRunId: head } }, env);
  assert.equal(bare.status, 400, bare.text);
  assert.match(bare.json.error, /no room decision this run was built on/);
  const legacy = { section: "95-703 A", meeting: 0, days: "MW", start: 540, end: 620, mini: "F", fromRoom: "HBH 1002", fromSeats: 3, toRoom: "HBH 2000", toSeats: 5, seatsNeeded: 4, students: 4, with: [], stage: "before", why: "moved" };
  env.seed(`terms/t1/runs/${runId}`, { ...doc, roomMoves: [legacy] });
  const old = await fx.call(restoreRoute, "POST", { email: fx.ERIN, params: { termId: "t1", runId }, body: { baseRunId: head } }, env);
  assert.equal(old.status, 201, old.text);
  assert.deepEqual(env.db.read(`terms/t1/runs/${old.json.run.id}`).roomMoves, [legacy]);
});

test("Codex review (#144): the fire limit's records are bounded by the run's own rows, one per student and course", async () => {
  const { checkFireLimit } = await import("./store.ts");
  // 2,101 Master-locked students in a 100-seat room and no other section: the engine keeps 100 and leaves 2,001 out,
  // each with its needs-attention row and its record; the old fixed cap (2,000) refused that valid build
  const ids = Array.from({ length: 2101 }, (_, i) => `s${String(i).padStart(5, "0")}`);
  const dataset = { students: ids.map((andrewId) => ({ andrewId, program: "P" })), sections: [{ course: "10-100", section: "A" }] };
  const assignments = ids.slice(0, 100).map((a) => [a, "10-100", "10-100 A", true]);
  const unplaced = ids.slice(100).map((a) => [a, "10-100", "no seat: R 1 is full on MW 9:30AM-10:50AM (100 seats); the room can't be overfilled"]);
  const record = (a) => ({ andrewId: a, course: "10-100", from: "10-100 A", to: null, room: "R 1", seats: 100, days: "MW", start: 570, end: 650, mini: "F" });
  const fire = ids.slice(100).map(record);
  assert.equal(checkFireLimit(fire, dataset, assignments, unplaced).length, 2001);
  // one record per student and course (the engine keeps one, where they ended), so the run's rows bound the list
  assert.throws(() => checkFireLimit([...fire, record(ids[100])], dataset, assignments, unplaced), /lists s00100 in 10-100 a second time/);
  assert.throws(() => checkFireLimit(fire, dataset, assignments, unplaced.slice(1)), /must be in needs attention for 10-100/);
});
