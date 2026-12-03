// node --test src/lib/room-overage.test.mjs — PR 4a.1 (2026-11-10): a course's students are spread across its sections,
// each section is checked against its room at that moment, and a section over its room has students transferred to a
// section of the course whose room has space. 2026-11-19 (the owner's build plan, 8.2): the office can approve a room
// past its seats. Mark final asks about each such room by its label, records the rooms with their numbers, and the
// room stays counted on every page. A hand save into a full room is still refused (save-gates, room-seats-race).
// Through the REAL routes on the in-memory Firestore (test-firestore.mjs; never a live database), with the engine's
// export stood in (fx.stubEngine). Synthetic ids only.
//   90-777 A1: TR 1:00 PM, max 40, in HBH 1202 (50 seats stored with the run), 44 enrolled elsewhere + 6 placed = 50.
//   90-777 A2: TR 3:00 PM, max 40, in HBH 1204 (60 seats), empty. The Rooms page lowers HBH 1202 to 45: 50 / 45, +5.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { withSavedSeatsLowered } = await import("./rooms.ts");
const { overMaxFigure, parseRoomAcceptKey, roomAcceptKey, roomAcceptLine } = await import("./over-max.ts");
const { acksFromEvents, groupProblems, openCount, roomGroups, roomsAccepted } = await import("./problems.ts");
const { roomFix, roomFixActions, roomFixHref } = await import("./room-fix.ts");
const { liveDiff, readCounter } = await import("./live-watch.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  run: await route("terms/[termId]/runs/[runId]"),
  versions: await route("terms/[termId]/runs/[runId]/versions"),
  audit: await route("terms/[termId]/audit"),
  rooms: await route("terms/[termId]/rooms"),
  generate: await route("terms/[termId]/runs/[runId]/advisor-workbooks"),
  advisorTerm: await route("advisor/terms/[termId]"),
};
const t1 = { termId: "t1" };
const r1 = { termId: "t1", runId: "r1" };
const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));
const ungz = (b) => JSON.parse(gunzipSync(b).toString());
const ANN = "ann@school.edu"; // a BIDA advisor
const STUDENTS = [...fx.BIDA, ...fx.MAM]; // six

function dataset() {
  const ds = fx.dataset();
  const tr = (start) => [{ days: "TR", start, end: start + 80, room: "", roomCapacity: 0 }];
  ds.sections.push(
    { course: "90-777", section: "A1", title: "Room Rule", units: 6, mini: "F", capacity: 40, maxEnrollment: 40, enrolled: 44, room: "HBH 1202", roomCapacity: 50, meetings: tr(780) },
    { course: "90-777", section: "A2", title: "Room Rule", units: 6, mini: "F", capacity: 40, maxEnrollment: 40, enrolled: 0, room: "HBH 1204", roomCapacity: 60, meetings: tr(900) },
  );
  ds.recordsMax = true;
  return ds;
}
// x00000001's row is locked (a Master-sheet placement): never suggested for a move
const rows = () => [...fx.assignments(), ...STUDENTS.map((aid) => [aid, "90-777", "90-777 A1", aid === "x00000001"])];

let env;
let engine;
function fresh({ saved } = {}) {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(dataset()) });
  env.seed("terms/t1/runs/r1/versions/v1", { ...env.db.read("terms/t1/runs/r1/versions/v1"), assignments: gz(rows()) });
  if (saved !== undefined) setSaved(saved);
  for (const e of [fx.ERIN, fx.ED, fx.SUPER, ANN]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
  engine?.restore();
  engine = fx.stubEngine();
}
/** HBH 1202's seats as saved on the Rooms page (straight into the workspace, as rooms-store.setRoomCap stores them). */
const setSaved = (seats) =>
  env.seed("workspaces/ws1", { ...env.db.read("workspaces/ws1"), roomCaps: { HBH1202: { room: "HBH 1202", seats, updatedBy: fx.ERIN, updatedAt: "2026-11-10T15:00:00.000Z" } } });
const head = () => env.db.read("terms/t1/runs/r1").headVersionId;
const rowsOf = (id) => ungz(env.db.read(`terms/t1/runs/r1/versions/${id}`).assignments);
const LABEL = "HBH 1202 · 90-777 A1";
/** What an accept names: the room's label with the numbers shown (over-max.ts roomAcceptKey). */
const SHOWN = "HBH 1202 · 90-777 A1 50/45";
const QUESTION = "HBH 1202 has 50 students at the same moment and it has 45 seats, 5 over (90-777 A1). Mark final anyway? The files still say OVER ROOM.";
const markFinal = (extra = {}) => fx.call(R.run, "PATCH", { email: fx.ERIN, params: r1, body: { status: "final", baseVersionId: head(), ...extra } }, env);
const seen = (ds, assignments) => overMaxFigure(ds.sections, assignments, ds.recordsMax).over.filter((e) => e.kind === "room");
const acknowledge = (item) => fx.call(R.audit, "POST", { email: fx.ERIN, params: t1, body: { action: "acknowledge", runId: "r1", versionId: head(), item } }, env);
/** The finalize as recorded: the chain entry's details and the term audit row's meta. */
const finalized = () => ({
  chain: env.db.list("audit_chain").map((d) => d.data ?? d).filter((e) => e.type === "schedule.finalized").map((e) => e.details),
  rows: env.db.list("terms/t1/audit").filter((e) => e.action === "run_finalized").map((e) => e.meta),
});
/** Mark final asked (400 over_room, every room past its seats named in `pushed`) and wrote nothing. */
function assertAsked(res, pushed, why) {
  assert.equal(res.status, 400, `${why}: ${res.text}`);
  assert.equal(res.json.code, "over_room", why);
  assert.deepEqual(res.json.pushed, pushed, why);
  assert.equal(env.db.read("terms/t1/runs/r1").status, "draft", `${why}: nothing written`);
  assert.deepEqual(finalized(), { chain: [], rows: [] }, `${why}: nothing recorded`);
}

test("Mark final asks while HBH 1202 holds 50 in 45 seats, goes through once the room is named, and records it", async () => {
  fresh({ saved: 45 });
  const asked = await markFinal();
  assertAsked(asked, [SHOWN], "no field");
  assert.deepEqual(asked.json, { error: QUESTION, code: "over_room", pushed: [SHOWN] }, "the room, its numbers and how far over");
  assert.equal(roomAcceptKey({ key: LABEL, load: 50, capacity: 45 }), SHOWN);
  // only the room's own label with the numbers shown, in its own field, answers the question
  assertAsked(await markFinal({ confirmOverRoom: true }), [SHOWN], "a bare true confirms nothing");
  assertAsked(await markFinal({ confirmOverRoom: SHOWN }), [SHOWN], "a string is not a list");
  assertAsked(await markFinal({ confirmOverRoom: ["90-777 A1"] }), [SHOWN], "a section key is not the room");
  assertAsked(await markFinal({ confirmOverRoom: [LABEL] }), [SHOWN], "the label without the numbers shown");
  assertAsked(await markFinal({ confirmOverRoom: [`${LABEL} 50/50`, `${LABEL} 47/45`, `${LABEL} 50/46`] }), [SHOWN], "other numbers than the room holds now");
  assertAsked(await markFinal({ confirmOverRoom: ["HBH 1202 · 90-777 A1 + 90-777 A2 50/45"] }), [SHOWN], "a stale label (other sections in the room then)");
  assertAsked(await markFinal({ confirmOverCapacity: [SHOWN] }), [SHOWN], "never the section-max field");
  assertAsked(await markFinal({ confirmOverCapacity: true, confirmOverRoom: ["HBH 1204 · 90-777 A2 50/45"] }), [SHOWN], "another room's label");
  // the room is accepted on its own id (it was refused before 2026-11-19) ...
  const ack = await acknowledge(`over_max:${SHOWN}`);
  assert.equal(ack.status, 201, ack.text);
  // ... and that is not the confirm: Mark final still asks
  assertAsked(await markFinal(), [SHOWN], "an acceptance on the problem table is not Mark final's confirm");
  // accepted, and still counted: the room is never `acknowledged`, so the Dashboard, Results and Export keep it
  const lowered = withSavedSeatsLowered(dataset(), [{ key: "HBH1202", room: "HBH 1202", seats: 45 }]);
  const acks = acksFromEvents([ack.json.event], "r1");
  assert.deepEqual([...acks.keys()], [`over_max:${SHOWN}`]);
  const problems = groupProblems({ dataset: lowered, assignments: rows(), unplaced: [], acks });
  const [room] = roomGroups(problems);
  assert.equal(room.roomAccepted.by, fx.ERIN);
  assert.equal(room.acknowledged, undefined);
  assert.equal(roomGroups(problems).filter((g) => !g.acknowledged).length, 1, "the Dashboard's room figure still reads 1");
  assert.ok(openCount(problems, "over_max") >= 1, "still in the open count");
  assert.equal(roomsAccepted(problems).length, 1, "and shown as accepted");
  assert.deepEqual(seen(lowered, rows()).map((e) => [e.key, e.load, e.capacity]), [[LABEL, 50, 45]], "Results' figure counts it");
  // the question answered: marked final, and the room recorded with its numbers on the chain and the term's log
  const ok = await markFinal({ confirmOverRoom: [SHOWN] });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(env.db.read("terms/t1/runs/r1").status, "final");
  const rec = finalized();
  assert.equal(rec.chain.length, 1);
  assert.deepEqual(rec.chain[0].overRoomConfirmed, [SHOWN]);
  assert.equal(rec.chain[0].overRoomCount, undefined);
  assert.deepEqual(rec.rows.map((m) => m.overRoomConfirmed), [["HBH 1202 · 90-777 A1 50/45"]]);
  // no path raised a room's seats: the saved 45 and the run's own 50 are as they were
  assert.equal(env.db.read("workspaces/ws1").roomCaps.HBH1202.seats, 45);
  assert.equal(ungz(env.db.read("terms/t1/datasets/ds1").blob).sections.find((x) => x.course === "90-777" && x.section === "A1").roomCapacity, 50);
});

test("the fix still works: the suggested moves bring HBH 1202 within its seats, and Mark final then asks nothing and records no room", async () => {
  fresh({ saved: 45 });
  // the row's fix: 5 unlocked students to A2 (HBH 1204 has room), the locked one stays; pre-filled on Review
  const lowered = withSavedSeatsLowered(dataset(), [{ key: "HBH1202", room: "HBH 1202", seats: 45 }]);
  const [event] = seen(lowered, rows());
  const [group] = roomGroups(groupProblems({ dataset: lowered, assignments: rows(), unplaced: [] }));
  assert.equal(group.fixHref, roomFixHref("HBH 1202 · 90-777 A1"));
  const fix = roomFix(lowered, rows(), event);
  assert.equal(fix.kind, "move");
  assert.deepEqual(fix.moves.map((m) => [m.from, m.to]), Array(5).fill(["90-777 A1", "90-777 A2"]));
  assert.ok(!fix.moves.some((m) => m.andrewId === "x00000001"), "never the locked row");
  // Review's "Move 5 students to another section with space": one batch, through every save gate
  const saved = await fx.call(R.versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "batch", baseVersionId: head(), reason: "move 5 students out of HBH 1202 (past its seats)", actions: roomFixActions(fix.moves) } }, env);
  assert.equal(saved.status, 201, saved.text);
  assert.equal(rowsOf(head()).filter((r) => r[2] === "90-777 A1").length, 1, "44 + 1 = 45 in 45 seats");
  // PR 4b-1 (decision 4, by default): the five are saved locked in A2, so a rebuild keeps the transfer
  const movedIds = new Set(fix.moves.map((m) => m.andrewId));
  assert.deepEqual(rowsOf(head()).filter((r) => movedIds.has(r[0]) && r[1] === "90-777").map((r) => [r[2], r[3]]), Array(5).fill(["90-777 A2", true]));
  assert.deepEqual(seen(lowered, rowsOf(head())), []);
  const ok = await markFinal();
  assert.equal(ok.status, 200, ok.text);
  assert.equal(env.db.read("terms/t1/runs/r1").status, "final");
  const rec = finalized();
  assert.equal(rec.chain.length, 1);
  assert.ok(!("overRoomConfirmed" in rec.chain[0]) && !("overRoomConfirmed" in rec.rows[0]), "no room over, nothing recorded");
});

test("Mark final: the Rooms page's seats are read inside the transaction (a lowering that lands meanwhile is asked about, with the seats at the commit); the run's own seats pass", async () => {
  const { adminDb } = await import("./firebaseAdmin.ts");
  const lowering = async (extra) => {
    fresh(); // nothing saved: 50 in the 50 seats stored with the run
    const db = adminDb();
    const real = db.runTransaction;
    db.runTransaction = function (fn, opts) {
      setSaved(45); // a colleague lowers HBH 1202 after the page's checks, before the commit
      return real.call(this, fn, opts);
    };
    try {
      return await markFinal(extra);
    } finally {
      db.runTransaction = real;
    }
  };
  const r = await lowering();
  assertAsked(r, [SHOWN], "the page saw 50 seats, the commit reads 45");
  assert.match(r.json.error, /^HBH 1202 has 50 students at the same moment and it has 45 seats, 5 over/);
  // the keys sent for that room: marked final, and the numbers recorded are the seats at the commit (45), not the page's 50
  const named = await lowering({ confirmOverRoom: [SHOWN] });
  assert.equal(named.status, 200, named.text);
  assert.deepEqual(finalized().chain.map((d) => d.overRoomConfirmed), [["HBH 1202 · 90-777 A1 50/45"]]);
  assert.deepEqual(finalized().rows.map((m) => m.overRoomConfirmed), [["HBH 1202 · 90-777 A1 50/45"]]);
  fresh();
  assert.equal((await markFinal()).status, 200, "50 in 50 seats is within them");
  assert.ok(!("overRoomConfirmed" in finalized().chain[0]));
});

test("a stored past year (baseline) with a room past its seats is marked final as it was: never asked, nothing recorded", async () => {
  fresh({ saved: 45 });
  env.seed("terms/t1/runs/r1", { ...env.db.read("terms/t1/runs/r1"), kind: "baseline" });
  const ok = await markFinal();
  assert.equal(ok.status, 200, ok.text);
  assert.equal(env.db.read("terms/t1/runs/r1").status, "final");
  const rec = finalized();
  assert.equal(rec.chain.length, 1);
  assert.ok(!("overRoomConfirmed" in rec.chain[0]) && !("overRoomConfirmed" in rec.rows[0]));
  // and a field it is sent anyway records nothing for it
  fresh({ saved: 45 });
  env.seed("terms/t1/runs/r1", { ...env.db.read("terms/t1/runs/r1"), kind: "baseline" });
  assert.equal((await markFinal({ confirmOverRoom: [SHOWN] })).status, 200);
  assert.ok(!("overRoomConfirmed" in finalized().chain[0]));
});

test("the amount accepted is the amount shown: a room lowered again after the dialog is asked about again with the new numbers", async () => {
  fresh({ saved: 45 });
  const { adminDb } = await import("./firebaseAdmin.ts");
  const db = adminDb();
  const real = db.runTransaction;
  db.runTransaction = function (fn, opts) {
    setSaved(30); // the dialog said 5 over; HBH 1202 is lowered to 30 before the commit
    return real.call(this, fn, opts);
  };
  let asked;
  try {
    asked = await markFinal({ confirmOverRoom: [SHOWN] });
  } finally {
    db.runTransaction = real;
  }
  const now = "HBH 1202 · 90-777 A1 50/30";
  assertAsked(asked, [now], "shown 5 over, 20 over at the commit");
  assert.match(asked.json.error, /^HBH 1202 has 50 students at the same moment and it has 30 seats, 20 over/);
  // the Export page's second dialog names every room in `pushed` with the server's numbers, and sends exactly those
  assert.deepEqual(parseRoomAcceptKey(now), { label: LABEL, load: 50, capacity: 30 });
  assert.equal(roomAcceptLine(now), "HBH 1202 · 90-777 A1: 50 students at the same moment, 30 seats, 20 over.");
  assert.equal(roomAcceptLine("HBH 9 · 90-000 Z 2/1"), "HBH 9 · 90-000 Z: 2 students at the same moment, 1 seat, 1 over.");
  assert.equal(roomAcceptLine(LABEL), LABEL, "a text without numbers is shown as it is");
  const ok = await markFinal({ confirmOverRoom: asked.json.pushed });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual(finalized().chain[0].overRoomConfirmed, [now], "the record is what the person was shown the second time");
});

/** `change` edits the fixture dataset before it is stored; `caps`: the seats saved on the Rooms page. */
function freshWith(change, caps = {}) {
  fresh();
  const ds = dataset();
  change(ds);
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds) });
  env.seed("workspaces/ws1", {
    ...env.db.read("workspaces/ws1"),
    roomCaps: Object.fromEntries(Object.entries(caps).map(([room, seats]) => [room.replace(/ /g, ""), { room, seats, updatedBy: fx.ERIN, updatedAt: "2026-11-10T15:00:00.000Z" }])),
  });
  return ds;
}

test("two rooms past their seats: naming one still asks and names both; naming both marks final and records both with their numbers", async () => {
  const A2 = "HBH 1204 · 90-777 A2 61/60";
  freshWith((ds) => { ds.sections.find((x) => x.course === "90-777" && x.section === "A2").enrolled = 61; }, { "HBH 1202": 45 });
  const asked = await markFinal({ confirmOverRoom: [SHOWN] });
  assertAsked(asked, [SHOWN, A2], "one of two named");
  assert.equal(
    asked.json.error,
    "HBH 1202 has 50 students at the same moment and it has 45 seats, 5 over (90-777 A1). HBH 1204 has 61 students at the same moment and it has 60 seats, 1 over (90-777 A2). Mark final anyway? The files still say OVER ROOM.",
  );
  assertAsked(await markFinal({ confirmOverRoom: [A2] }), [SHOWN, A2], "the other one named");
  const ok = await markFinal({ confirmOverRoom: [A2, SHOWN, "HBH 9999 · 90-000 Z 9/1"] }); // order and an extra label do not matter
  assert.equal(ok.status, 200, ok.text);
  const rec = finalized();
  assert.deepEqual(rec.chain[0].overRoomConfirmed, ["HBH 1202 · 90-777 A1 50/45", "HBH 1204 · 90-777 A2 61/60"]);
  assert.deepEqual(rec.rows[0].overRoomConfirmed, rec.chain[0].overRoomConfirmed, "only the rooms past their seats, never the extra label");
});

test("a room label longer than 80 characters (eight sections in one room at one moment) is confirmed by key and accepted on its own id", async () => {
  const keys = Array.from({ length: 8 }, (_, i) => `91-70${i + 1} A`);
  const long = `HBH 9000 · ${keys.join(" + ")}`;
  assert.ok(long.length > 80 && long.length <= 300, String(long.length));
  freshWith((ds) => {
    for (const k of keys) {
      ds.sections.push({ course: k.split(" ")[0], section: "A", title: "Cross-listed", units: 6, mini: "F", capacity: 5, maxEnrollment: 5, enrolled: 1, room: "HBH 9000", roomCapacity: 5, meetings: [{ days: "MW", start: 1140, end: 1220, room: "", roomCapacity: 0 }] });
    }
  });
  const asked = await markFinal();
  assertAsked(asked, [`${long} 8/5`], "8 in 5 seats");
  assertAsked(await markFinal({ confirmOverCapacity: [`${long} 8/5`] }), [`${long} 8/5`], "the section-max reader would drop it at 80 anyway");
  const ack = await acknowledge(`over_max:${long} 8/5`);
  assert.equal(ack.status, 201, ack.text);
  const ok = await markFinal({ confirmOverRoom: asked.json.pushed });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual(finalized().chain[0].overRoomConfirmed, [`${long} 8/5`]);
});

test("more than 50 rooms: all must be named, the first 50 are recorded by name and the count says how many", async () => {
  freshWith((ds) => {
    for (let i = 0; i < 51; i++) {
      ds.sections.push({ course: `92-${String(100 + i)}`, section: "A", title: "Small room", units: 6, mini: "F", capacity: 5, maxEnrollment: 5, enrolled: 2, room: `WEH ${100 + i}`, roomCapacity: 1, meetings: [{ days: "MW", start: 1140, end: 1220, room: "", roomCapacity: 0 }] });
    }
  });
  const asked = await markFinal();
  assert.equal(asked.status, 400, asked.text);
  assert.equal(asked.json.pushed.length, 51);
  assert.match(asked.json.error, / And 46 more\. Mark final anyway\? The files still say OVER ROOM\.$/);
  assertAsked(await markFinal({ confirmOverRoom: asked.json.pushed.slice(0, 50) }), asked.json.pushed, "one left out");
  const ok = await markFinal({ confirmOverRoom: asked.json.pushed });
  assert.equal(ok.status, 200, ok.text);
  const [details] = finalized().chain;
  assert.equal(details.overRoomConfirmed.length, 50);
  assert.equal(details.overRoomCount, 51);
  assert.equal(details.truncated, undefined, "the chain kept the record");
  assert.deepEqual([finalized().rows[0].overRoomConfirmed.length, finalized().rows[0].overRoomCount], [50, 51]);
});

test("50 rooms with long labels: the chain entry keeps the run number and the rooms that fit, and the count says how many there were", async () => {
  // 16 sections in each room at one moment: a label of about 190 characters, so 50 of them pass the chain's 8,000
  freshWith((ds) => {
    for (let r = 0; r < 50; r++) {
      for (let i = 0; i < 16; i++) {
        ds.sections.push({ course: `93-${String(100 + r)}`, section: `S${String(10 + i)}`, title: "Cross-listed", units: 6, mini: "F", capacity: 5, maxEnrollment: 5, enrolled: 1, room: `PH ${100 + r}`, roomCapacity: 5, meetings: [{ days: "MW", start: 1140, end: 1220, room: "", roomCapacity: 0 }] });
      }
    }
  });
  const asked = await markFinal();
  assert.equal(asked.status, 400, asked.text);
  assert.equal(asked.json.pushed.length, 50);
  assert.ok(asked.json.pushed.every((k) => k.length > 150 && k.length <= 300 && k.endsWith(" 16/5")), asked.json.pushed[0]);
  assert.ok(asked.json.pushed.join("").length > 8000, "all of them would pass the chain's cap");
  const ok = await markFinal({ confirmOverRoom: asked.json.pushed });
  assert.equal(ok.status, 200, ok.text);
  const { chain: [details], rows: [meta] } = finalized();
  assert.equal(details.truncated, undefined, "the chain kept the record");
  assert.equal(details.number, env.db.read("terms/t1/runs/r1").number);
  assert.ok(details.overRoomConfirmed.length > 0 && details.overRoomConfirmed.length < 50, String(details.overRoomConfirmed.length));
  assert.ok(details.overRoomConfirmed.join("").length <= 6000);
  assert.deepEqual(details.overRoomConfirmed, asked.json.pushed.slice(0, details.overRoomConfirmed.length), "the first ones, in the figure's order");
  assert.equal(details.overRoomCount, 50, "fewer named than there were: the count is recorded");
  assert.deepEqual([meta.overRoomConfirmed, meta.overRoomCount], [details.overRoomConfirmed, 50], "the term's log and the chain agree");
});

test("the room confirm is read only for Mark final: a label change carrying it records nothing, and a run with no room over ignores it", async () => {
  fresh({ saved: 45 });
  const labelled = await fx.call(R.run, "PATCH", { email: fx.ERIN, params: r1, body: { label: "Erin's draft", confirmOverRoom: [SHOWN] } }, env);
  assert.equal(labelled.status, 200, labelled.text);
  const run = env.db.read("terms/t1/runs/r1");
  assert.deepEqual([run.status, run.label], ["draft", "Erin's draft"]);
  assert.deepEqual(finalized(), { chain: [], rows: [] });
  const chain = env.db.list("audit_chain").map((d) => d.data ?? d);
  assert.ok(chain.some((e) => e.type === "schedule.label"));
  assert.ok(!JSON.stringify(chain).includes("overRoomConfirmed"));
  assertAsked(await markFinal(), [SHOWN], "the label change answered nothing");
  // no room over (50 in the run's own 50 seats): a confirm it is sent is ignored and nothing is recorded
  fresh();
  const ok = await markFinal({ confirmOverRoom: [SHOWN, "made up"] });
  assert.equal(ok.status, 200, ok.text);
  assert.ok(!("overRoomConfirmed" in finalized().chain[0]) && !("overRoomConfirmed" in finalized().rows[0]));
});

test("acknowledge: Export's Room seats item, and a room's own id only while the seats now put it past them", async () => {
  fresh({ saved: 45 });
  const item = await acknowledge("over_room");
  assert.equal(item.status, 201, item.text);
  assert.equal(item.json.event.meta.item, "over_room");
  const refusal = { error: "item must name a problem this version has." };
  const madeUp = ["HBH 1204 · 90-777 A2 50/45", "HBH 1202 · 90-777 A2 50/45", "HBH 7777 · 90-777 A1 50/45", "HBH 1202 · 90-777 A1 + 90-777 A2 50/45"];
  // the room's label alone, or with numbers it does not hold now, names nothing: an accept is for the amount shown
  const stale = [LABEL, `${LABEL} 47/45`, `${LABEL} 50/50`, `${LABEL} 50/30`];
  for (const made of [...madeUp, ...stale].map((x) => `over_max:${x}`)) {
    const r = await acknowledge(made);
    assert.equal(r.status, 400, `${made}: ${r.text}`);
    assert.deepEqual(r.json, refusal, made);
  }
  // a section's own id is still accepted as before, and never stands for the room
  assert.equal((await acknowledge("over_max:90-777 A1")).status, 201);
  // the room's id: refused while the room is within its seats, accepted once the seats now put it over
  setSaved(50);
  assert.equal((await acknowledge(`over_max:${SHOWN}`)).status, 400, "50 in 50 seats: not a problem this version has");
  setSaved(45);
  const accepted = await acknowledge(`over_max:${SHOWN}`);
  assert.equal(accepted.status, 201, accepted.text);
  // lowered again: the accept at 5 over does not stand for 20 over. The room is still counted, and reads not accepted
  setSaved(30);
  const further = withSavedSeatsLowered(dataset(), [{ key: "HBH1202", room: "HBH 1202", seats: 30 }]);
  const acks = acksFromEvents([accepted.json.event], "r1");
  const [at30] = roomGroups(groupProblems({ dataset: further, assignments: rows(), unplaced: [], acks }));
  assert.deepEqual([at30.id, at30.title, at30.roomAccepted], ["over_max:HBH 1202 · 90-777 A1 50/30", LABEL, undefined]);
  const [at45] = roomGroups(groupProblems({ dataset: withSavedSeatsLowered(dataset(), [{ key: "HBH1202", room: "HBH 1202", seats: 45 }]), assignments: rows(), unplaced: [], acks }));
  assert.equal(at45.roomAccepted.by, fx.ERIN, "back at the numbers accepted, the accept stands");
  assert.equal((await acknowledge(`over_max:${SHOWN}`)).status, 400, "the old numbers name nothing now");
  assert.equal((await acknowledge("over_max:HBH 1202 · 90-777 A1 50/30")).status, 201, "the new amount is accepted by itself");
  setSaved(50);
  assert.equal((await acknowledge(`over_max:${SHOWN}`)).status, 400, "raised back: a new accept names nothing");
  // an advisor-level reader cannot accept (edit rights, as every acknowledge)
  const viewer = await fx.call(R.audit, "POST", { email: ANN, params: t1, body: { action: "acknowledge", runId: "r1", versionId: head(), item: "over_room" } }, env);
  assert.ok(viewer.status === 403 || viewer.status === 401, viewer.text);
});

test("a colleague's lowering reaches an open tab: every live term of the workspace's seats counter moves, a staff tab reads the seats again", async () => {
  fresh();
  const counter = (t) => readCounter(env.db.read(`term_live/${t}`));
  const before = counter("t1");
  const r = await fx.call(R.rooms, "PATCH", { email: fx.ERIN, params: { termId: "t2" }, body: { room: "HBH 1202", seats: 45 } }, env); // saved from another term
  assert.equal(r.status, 200, r.text);
  const after = counter("t1");
  assert.equal(after.seats, before.seats + 1);
  assert.deepEqual(liveDiff(before, after, "all"), { schedule: false, requests: false, seats: true, decisions: false, other: false }, "the tab re-reads the seats; no terms reload");
  assert.ok(liveDiff(before, after, ["BIDA"])?.seats, "an advisor's tab of the term's programs wakes too");
  assert.equal(counter("tpast").seats, 1, "every live term of the workspace");
  assert.equal(env.db.read("term_live/tother"), undefined, "never another workspace's");
  // what the tab reads again: the rooms route answers the new number
  const caps = await fx.call(R.rooms, "GET", { email: fx.ED, params: t1 }, env);
  assert.deepEqual(caps.json.roomCaps.map((c) => [c.room, c.seats]), [["HBH 1202", 45]]);
  // the same number again writes nothing and moves nothing
  await fx.call(R.rooms, "PATCH", { email: fx.ERIN, params: t1, body: { room: "HBH 1202", seats: 45 } }, env);
  assert.equal(counter("t1").seats, after.seats);
  // the provider: a seats diff re-reads the capacities, so does focus; the Dashboard reads the provider's
  const src = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
  const provider = src("../components/AppProvider.tsx");
  assert.match(provider, /if \(diff\.seats\) setSeatsTick\(\(n\) => n \+ 1\);/);
  assert.match(provider, /\}, \[capsTermId, seatsTick\]\);/);
  assert.match(provider, /refetchOnFocus\(\(\) => setSeatsTick\(\(n\) => n \+ 1\)\)/);
});

test("the Dashboard is keyed by the term and its head run, and shows no figure until the seats are read (nothing stale)", () => {
  const page = readFileSync(new URL("../app/(app)/page.tsx", import.meta.url), "utf8");
  assert.ok(page.includes('return <Dashboard key={`${term.id}/${term.headRunId ?? ""}`} term={term} />;'), "a new run or term remounts it");
  assert.match(page, /const ds = useMemo\(\(\) => \(stored && capsNow\.caps \? withSavedSeatsLowered\(stored, capsNow\.caps, capsNow\.sheet\) : null\)/);
  assert.match(page, /\{capsError && !capsNow\.caps && <Notice tone="bad">\{capsError\}<\/Notice>\}/);
  const provider = readFileSync(new URL("../components/AppProvider.tsx", import.meta.url), "utf8");
  // {caps, error}: a failed read keeps what was read before and says why; another term's caps are never answered
  assert.match(provider, /roomCaps: \{ termId: string; caps: RoomCap\[\] \| null; sheet: Pick<RoomSheet, "rooms"> \| null; error: unknown \} \| null;/);
  assert.match(provider, /return term && roomCaps\?\.termId === term\.id\n\s+\? \{ caps: roomCaps\.caps, sheet: roomCaps\.sheet, error: roomCaps\.error, retry \}\n\s+: \{ caps: null, sheet: null, error: null, retry \};/);
});

test("advisor workbooks: made with the seats now, a lowered room makes a new copy, and none is made when the seats can't be read", async () => {
  fresh();
  env.seed("archives/fbida", { ...env.db.read("archives/fbida"), deleted: true }); // the fixture's own copy of r1 v1
  const generate = () => fx.call(R.generate, "POST", { email: fx.ERIN, params: r1, body: { programs: ["BIDA"] } }, env);
  const first = await generate();
  assert.equal(first.status, 200, first.text);
  const a1 = (call) => call.body.dataset.sections.find((s) => s.section === "A1" && s.course === "90-777");
  assert.equal(a1(engine.calls[0]).room_capacity, 50);
  assert.equal(first.json.files[0].file.generated.seatsKey, undefined, "the run's own seats");
  assert.equal((await generate()).json.files[0].unchanged, true, "the same seats: the copy on record");
  setSaved(45);
  const lowered = await generate();
  assert.equal(lowered.json.files[0].unchanged, undefined, "a lowered room is a new copy");
  assert.notEqual(lowered.json.files[0].file.id, first.json.files[0].file.id);
  assert.equal(lowered.json.files[0].file.generated.seatsKey, "HBH1202=45");
  assert.equal(a1(engine.calls.at(-1)).room_capacity, 45, "the engine is sent the seats now");
  // fail closed: the workspace can't be read, so no workbook (and no engine call)
  const calls = engine.calls.length;
  const proto = Object.getPrototypeOf(env.db.doc("workspaces/ws1"));
  const get = proto.get;
  proto.get = async function () {
    if (this.path === "workspaces/ws1") throw Object.assign(new Error("14 UNAVAILABLE: stand-in outage"), { code: 14 });
    return get.call(this);
  };
  try {
    const failed = await generate();
    assert.ok(failed.status >= 500, failed.text);
  } finally {
    proto.get = get;
  }
  assert.equal(engine.calls.length, calls);
  // PR #153 MEDIUM-LOW: a failed latest-dataset read is not treated as "no files"
  env.seed("terms/t1/datasets/dsLatest", { ...env.db.read("terms/t1/datasets/ds1") });
  env.seed("terms/t1", { ...env.db.read("terms/t1"), latestDatasetId: "dsLatest" });
  const get2 = proto.get;
  proto.get = async function () {
    if (this.path === "terms/t1/datasets/dsLatest") throw Object.assign(new Error("14 UNAVAILABLE: stand-in outage"), { code: 14 });
    return get2.call(this);
  };
  try {
    const failedRead = await generate();
    assert.ok(failedRead.status >= 500, failedRead.text);
  } finally {
    proto.get = get2;
  }
  assert.equal(engine.calls.length, calls);
});

test("the advisors' view and live refresh read the seats now, or say 'seats unknown' (never the run's own)", async () => {
  fresh({ saved: 35 }); // below the max of 40, so the room is the side that binds: 50 / 35
  const viewOf = async (path = "/api/x") => (await fx.call(R.advisorTerm, "GET", { email: ANN, params: t1, path }, env)).json.view;
  const a1 = (v) => v.sections.find((s) => s.key === "90-777 A1");
  // BIDA students are placed in 90-777, so the section is in the advisor's view: 50 in 35 seats, 15 over (the run's
  // own 50 seats would leave the max binding: 10 over)
  assert.equal(a1(await viewOf()).seatsLeft, -15);
  const live = `/api/x?${new URLSearchParams({ live: "1", run: "r1", version: "v1", since: "v1" })}`;
  assert.equal(a1(await viewOf(live)).seatsLeft, -15, "the live refresh too");
  const proto = Object.getPrototypeOf(env.db.doc("workspaces/ws1"));
  const get = proto.get;
  proto.get = async function () {
    if (this.path === "workspaces/ws1") throw Object.assign(new Error("14 UNAVAILABLE: stand-in outage"), { code: 14 });
    return get.call(this);
  };
  try {
    for (const v of [await viewOf(), await viewOf(live)]) {
      assert.equal(v.seatsUnknown, true);
      assert.equal(a1(v).seatsLeft, null, "no number from the run's 50 seats");
      assert.equal(a1(v).seat, undefined);
    }
  } finally {
    proto.get = get;
  }
});
