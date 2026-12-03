// node --test src/lib/room-seats-race.test.mjs — round 2 (2026-10-31, #114, audit section 7): two people race for the
// last seat of a shared ROOM, through the REAL versions route on the in-memory Firestore (test-firestore.mjs: a
// transaction's commit is refused and its callback re-run when a document it read changed). No new mechanism: the
// saveVersion transaction refuses a save whose base is no longer the run's head (STALE), and the room rule runs inside
// that transaction on the head it read, so the loser, retried on the new head, is refused with the room named.
// History: until 2026-11-09 the loser could confirm the room by a section-max key; from then no confirmation passed a
// room. 2026-11-20 (build plan 8.2 and 10): the room has its own question. The loser, on the new head, is asked about
// the room with its numbers (400 over_room with `pushed`); only that room's own key with those numbers, in
// `confirmOverRoom`, answers it, never a section-max key or a blanket flag, and the client helper (api.ts
// withConfirms) turns the question into a dialog. Synthetic ids only.
//   The room: 95-703 A (max 10, 3 placed) and 90-801 A (max 10, 1 taken elsewhere) meet MW 9:00 in HBH 1002, 5 seats:
//   4 / 5, one seat left, while 95-703 A alone has 7.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { STALE } = await import("./store.ts");

const versions = await import(new URL("../app/api/terms/[termId]/runs/[runId]/versions/route.ts", import.meta.url).href);
const r1 = { termId: "t1", runId: "r1" };
const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));
const ungz = (b) => JSON.parse(gunzipSync(b).toString());

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  const ds = fx.dataset();
  const a = ds.sections.find((s) => s.course === "95-703" && s.section === "A");
  Object.assign(a, { capacity: 10, room: "HBH 1002", roomCapacity: 5 });
  ds.sections.push({ course: "90-801", section: "A", title: "Partner", units: 12, mini: "F", meetings: a.meetings, capacity: 10, enrolled: 1, room: "hbh 1002", roomCapacity: 5 });
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds) });
  for (const e of [fx.ERIN, fx.ED, fx.SUPER]) forgetNoAccess(e);
}
const head = () => env.db.read("terms/t1/runs/r1").headVersionId;
const rowsOf = (id) => ungz(env.db.read(`terms/t1/runs/r1/versions/${id}`).assignments);
const unplacedOf = (id) => ungz(env.db.read(`terms/t1/runs/r1/versions/${id}`).unplaced);
const inRoom = (id) => rowsOf(id).filter((r) => r[2] === "95-703 A").length + 1; // + 90-801 A's one taken elsewhere

/** Review's move panel: one pair moves, on the base version given (both racers read v1). */
const move = (email, base, student, extra = {}) =>
  fx.call(versions, "POST", {
    email,
    params: r1,
    body: {
      kind: "move",
      baseVersionId: base,
      reason: "moved by hand",
      assignments: rowsOf(base).map((r) => (r[0] === student && r[1] === "95-703" ? [r[0], r[1], "95-703 A", r[3]] : r)),
      unplaced: unplacedOf(base),
      summary: fx.SUMMARY,
      change: { student, course: "95-703" },
      ...extra,
    },
  }, env);

/** The room's question at 6 students in 5 seats, and the key that answers it. */
const ROOM_KEY = "HBH 1002 · 95-703 A + 90-801 A 6/5";
const ROOM_QUESTION = "HBH 1002 would have 6 students at the same moment and it has 5 seats, 1 over (95-703 A and 90-801 A meet there together). Save anyway?";
const chainOf = (type) => env.db.list("audit_chain").map((d) => d.data ?? d).filter((e) => e.type === type).map((e) => e.details);

// 2026-11-20 (re-pinned once): on the new head the room refused the loser, confirmed or not. Now it asks.
test("the last seat of a shared room, raced: one save wins, the other is STALE, and on the new head the room asks before the sixth seat", async () => {
  fresh();
  assert.equal(inRoom("v1"), 4);
  const [x, y] = await Promise.all([move(fx.ERIN, "v1", "x00000003"), move(fx.ED, "v1", "x00000004")]);
  const statuses = [x.status, y.status].sort();
  assert.deepEqual(statuses, [201, 409], `${x.text} | ${y.text}`);
  const lost = x.status === 409 ? x : y;
  assert.equal(lost.json.error, STALE);
  assert.equal(inRoom(head()), 5, "the winner took the last seat: 5 / 5");
  // the loser reloads and tries again on the new head: the room has no seat now, and nothing but the room's own key
  // with the numbers shown answers the question
  const loser = x.status === 409 ? [fx.ERIN, "x00000003"] : [fx.ED, "x00000004"];
  const won = head();
  for (const extra of [{}, { confirmOverCapacity: true }, { confirmOverCapacity: ["95-703 A"] }, { confirmOverCapacity: ["HBH 1002 · 95-703 A + 90-801 A"] },
    { confirmOverCapacity: [ROOM_KEY] }, { confirmOverRoom: ["HBH 1002 · 95-703 A + 90-801 A"] }, { confirmOverRoom: true }, { confirmOverRoom: ["HBH 1002 · 95-703 A + 90-801 A 5/5"] }]) {
    const res = await move(loser[0], head(), loser[1], extra);
    assert.equal(res.status, 400, res.text);
    assert.deepEqual(res.json, { error: ROOM_QUESTION, code: "over_room", pushed: [ROOM_KEY] }, JSON.stringify(extra));
    assert.equal(head(), won, "nothing written");
  }
  const yes = await move(loser[0], head(), loser[1], { confirmOverRoom: [ROOM_KEY] });
  assert.equal(yes.status, 201, yes.text);
  assert.equal(inRoom(head()), 6, "the sixth student, after the person was shown 6 / 5");
  assert.deepEqual(chainOf("schedule.move").map((d) => d.overRoomConfirmed).filter(Boolean), [[ROOM_KEY]]);
});

test("one at a time: the second save on a stale base is refused even though 95-703 A alone still has seats", async () => {
  fresh();
  const first = await move(fx.ERIN, "v1", "x00000003");
  assert.equal(first.status, 201, first.text);
  const stale = await move(fx.ED, "v1", "x00000004", { confirmOverCapacity: ["95-703 A"] });
  assert.equal(stale.status, 409, stale.text);
  assert.equal(stale.json.error, STALE, "a confirmation never skips the version check");
  assert.equal(inRoom(head()), 5);
});

// Round 2 review (2026-10-31, policy G): a confirmation covers only the sections and rooms the person was shown. The
// Ask plan's red row (95-703 C over its max of 1) assumed every row applied; with row 1 unticked it is no longer over,
// while the room HBH 1002 goes to 6 / 5. 2026-11-20 (re-pinned once; refused with no question before): no section-max
// confirmation answers for the room; the server asks about the room itself and the client helper turns that into a
// dialog. "No" saves nothing. "Yes" saves and records the room.
test("Ask Apply: no section-max confirmation puts HBH 1002 past its seats; the helper asks about the room, no saves nothing, yes saves and records", async () => {
  fresh();
  const P = await import("./ask-plan.ts");
  const { withConfirms, ApiError } = await import("./api.ts");
  const ds = ungz(env.db.read("terms/t1/datasets/ds1").blob);
  ds.sections.find((s) => s.course === "95-703" && s.section === "C").capacity = 1;
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds) });
  const intents = [
    { kind: "move", andrewId: "x00000101", course: "95-703", to: "95-703 C" }, // frees a room seat
    { kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 A" },
    { kind: "move", andrewId: "x00000004", course: "95-703", to: "95-703 A" },
    { kind: "override_capacity", andrewId: "x00000102", course: "95-703", to: "95-703 C" },
  ];
  const plan = P.expandAskIntents(intents, ds, rowsOf("v1"), fx.unplaced(), ds.students, "v1");
  assert.deepEqual(plan.rows.map((r) => [r.student, r.to, r.overCapacity]), [
    ["x00000101", "95-703 C", false], ["x00000003", "95-703 A", false], ["x00000004", "95-703 A", false], ["x00000102", "95-703 C", true],
  ]);
  const kept = plan.rows.slice(1); // the person unticks row 1
  const apply = (confirms = {}) =>
    fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: {
      kind: "batch", baseVersionId: "v1", reason: "Ask: x", actions: kept.flatMap((r) => r.actions), via: "ask",
      plan: { id: plan.id, request: "x", intents: plan.intents }, ...confirms } }, env);
  for (const shown of [undefined, ["95-703 C"], ["95-703 A", "95-703 C"], [], "95-703 A", false, true, [42], [ROOM_KEY]]) {
    const res = await apply(shown === undefined ? {} : { confirmOverCapacity: shown });
    assert.equal(res.status, 400, `${JSON.stringify(shown)}: ${res.text}`);
    assert.deepEqual(res.json, { error: ROOM_QUESTION, code: "over_room", pushed: [ROOM_KEY] }, JSON.stringify(shown));
    assert.equal(head(), "v1", "nothing written");
  }
  // the client helper: the room's answer has `pushed`, so it is a question, under the room's own code
  const asked = [];
  const save = async (c) => {
    const res = await apply(c);
    if (res.status !== 201) throw new ApiError(res.json.error, res.status, res.json.code ?? null, res.json.pushed ?? null);
    return res.json;
  };
  assert.equal(await withConfirms(save, async (code, m) => (asked.push([code, m]), false)), null, "the person said no");
  assert.deepEqual(asked, [["over_room", ROOM_QUESTION]]);
  assert.equal(head(), "v1", "no: nothing saved");
  const saved = await withConfirms(save, async (code, m) => (asked.push([code, m]), true));
  assert.deepEqual(asked, [["over_room", ROOM_QUESTION], ["over_room", ROOM_QUESTION]], "asked once more, and only about the room");
  assert.equal(saved.version.id, head());
  assert.equal(inRoom(head()), 6);
  assert.deepEqual(chainOf("schedule.batch").map((d) => [d.via, d.overRoomConfirmed]), [["ask", [ROOM_KEY]]]);
  assert.deepEqual(env.db.list("terms/t1/audit").filter((e) => e.action === "ask_change_applied").map((e) => e.meta.overRoomConfirmed), [[ROOM_KEY]]);
});

// 2026-11-20: api.ts withConfirms tells a room asked about from a room refused by `pushed`, never by the code alone.
test("withConfirms: over_room with pushed is asked, over_room without pushed is thrown, and an answer naming only keys already confirmed is thrown", async () => {
  const { withConfirms, ApiError, CONFIRM_TITLE } = await import("./api.ts");
  assert.equal(CONFIRM_TITLE.over_room, "Go past the room's seats?");
  const asked = [];
  const yes = async (code, m) => (asked.push([code, m]), true);
  // a hard refusal (an advisor's edit, an approval, one Ask proposal, a build): no `pushed`, so no question
  const hard = new ApiError("This change would put more students in a room than it has seats.", 400, "over_room", null);
  await assert.rejects(withConfirms(async () => { throw hard; }, yes), (e) => e === hard);
  await assert.rejects(withConfirms(async () => { throw new ApiError("x", 400, "over_room", []); }, yes), (e) => e.code === "over_room");
  assert.deepEqual(asked, []);
  // a question: asked, then sent again with exactly the rooms named, in the room's own field
  const sent = [];
  const out = await withConfirms(async (c) => {
    sent.push(c);
    if (!c.confirmOverRoom) throw new ApiError("Q1", 400, "over_room", ["R 6/5"]);
    if (!c.confirmOverCapacity) throw new ApiError("Q2", 400, "over_capacity", ["95-703 C"]);
    return "saved";
  }, yes);
  assert.equal(out, "saved");
  assert.deepEqual(asked, [["over_room", "Q1"], ["over_capacity", "Q2"]]);
  assert.deepEqual(sent, [{}, { confirmOverRoom: ["R 6/5"] }, { confirmOverRoom: ["R 6/5"], confirmOverCapacity: ["95-703 C"] }], "each code in its own field");
  // the room grew between the question and the save: asked again with the new numbers, and only those are sent
  asked.length = 0;
  const grown = [];
  await withConfirms(async (c) => {
    grown.push(c.confirmOverRoom);
    if (!c.confirmOverRoom?.includes("R 7/5")) throw new ApiError(c.confirmOverRoom ? "Q7" : "Q6", 400, "over_room", [c.confirmOverRoom ? "R 7/5" : "R 6/5"]);
    return "saved";
  }, yes);
  assert.deepEqual(asked, [["over_room", "Q6"], ["over_room", "Q7"]]);
  assert.deepEqual(grown, [undefined, ["R 6/5"], ["R 7/5"]]);
  // the server names only what was already confirmed: thrown, never asked in a loop
  asked.length = 0;
  await assert.rejects(withConfirms(async () => { throw new ApiError("again", 400, "over_room", ["R 6/5"]); }, yes), (e) => e.message === "again");
  assert.deepEqual(asked, [["over_room", "again"]], "asked once, then thrown");
});
