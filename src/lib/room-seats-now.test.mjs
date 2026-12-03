// node --test src/lib/room-seats-now.test.mjs — 2026-11-10 (the owner's rule: a room's seats at one moment are a hard
// limit; review finding 5): a save on an existing run, and the Dashboard's room figure, read each room's seats as the
// LOWER of the number stored with the run and the capacity saved on the Rooms page now (rooms.ts
// withSavedSeatsLowered, store.ts withSeatsNow). Through the REAL versions and restore routes on the in-memory
// Firestore (test-firestore.mjs), and the pure helper with the Dashboard's figure. Synthetic ids only.
//   95-703 A: MW 9:00, max 10, alone in HBH 1002 (6 seats stored with the run), holding 3. 95-703 B: MW 13:00, max 3,
//   holding 3. 95-703 C: TR 9:00, max 1, empty.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { fileSeatsSheet, runSeats, termRoomSeats, termSeatsSheet, thisTermSheet, withSavedSeatsLowered } = await import("./rooms.ts");
const { reportKey } = await import("./report-cache.ts");
const { overMaxFigure } = await import("./over-max.ts");
const { groupProblems, roomGroups } = await import("./problems.ts");

const versions = await import(new URL("../app/api/terms/[termId]/runs/[runId]/versions/route.ts", import.meta.url).href);
const restoreRoute = await import(new URL("../app/api/terms/[termId]/runs/[runId]/restore/route.ts", import.meta.url).href);
const runRoute = await import(new URL("../app/api/terms/[termId]/runs/[runId]/route.ts", import.meta.url).href);
const r1 = { termId: "t1", runId: "r1" };
const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));
const ungz = (b) => JSON.parse(gunzipSync(b).toString());

/** The run's dataset: 95-703 A alone in HBH 1002 with `stored` seats and a max of 10 (so only the room binds). */
function runDataset(stored = 6, extras = {}) {
  const ds = fx.dataset();
  const a = ds.sections.find((s) => s.course === "95-703" && s.section === "A");
  const max = extras.max ?? 10;
  Object.assign(a, {
    capacity: Math.min(max, stored),
    maxEnrollment: max,
    enrolled: extras.enrolled ?? 0,
    room: "HBH 1002",
    roomCapacity: stored,
  });
  ds.recordsMax = true;
  return ds;
}

let env;
/** `saved`: HBH 1002's capacity saved on the Rooms page now (none when undefined); `stored`: the run's own seats. */
function fresh({ saved, stored = 6 } = {}) {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(runDataset(stored)) });
  if (saved !== undefined) setSaved(saved);
  for (const e of [fx.ERIN, fx.ED, fx.SUPER]) forgetNoAccess(e);
}
/** Erin changes HBH 1002 on the Rooms page (the workspace's roomCaps, as rooms-store.setRoomCap stores it). */
const setSaved = (seats) =>
  env.seed("workspaces/ws1", { ...env.db.read("workspaces/ws1"), roomCaps: { HBH1002: { room: "HBH 1002", seats, updatedBy: fx.ERIN, updatedAt: "2026-11-10T15:00:00.000Z" } } });
const head = () => env.db.read("terms/t1/runs/r1").headVersionId;
const versionOf = (id) => env.db.read(`terms/t1/runs/r1/versions/${id}`);
const rowsOf = (id) => ungz(versionOf(id).assignments);
const unplacedOf = (id) => ungz(versionOf(id).unplaced);
const inA = (id) => rowsOf(id).filter((r) => r[2] === "95-703 A").length;

/** Review's move panel: one pair moves to `to`, on the base given. */
const move = (base, student, to, extra = {}) =>
  fx.call(versions, "POST", {
    email: fx.ERIN,
    params: r1,
    body: {
      kind: "move",
      baseVersionId: base,
      reason: "moved by hand",
      assignments: rowsOf(base).map((r) => (r[0] === student && r[1] === "95-703" ? [r[0], r[1], to, true] : r)),
      unplaced: unplacedOf(base),
      summary: fx.SUMMARY,
      change: { student, course: "95-703" },
      ...extra,
    },
  }, env);
/** 2026-11-20: a person's own save was asked about a room (`load` students in `seats` seats NOW) and wrote nothing.
 *  The key that answers it carries those numbers, so the seats in the answer are the Rooms page's at the commit. */
function assertRoomAsked(res, load, seats, { room = "HBH 1002", close = "Save anyway?" } = {}) {
  assert.equal(res.status, 400, res.text);
  assert.deepEqual(res.json, {
    error: `${room} would have ${load} students at the same moment and it has ${seats} seats, ${load - seats} over (95-703 A). ${close}`,
    code: "over_room",
    pushed: [`${room} · 95-703 A ${load}/${seats}`],
  });
  return res.json.pushed;
}
const confirmedRooms = (action = "move") => env.db.list("terms/t1/audit").filter((e) => e.action === action).map((e) => e.meta.overRoomConfirmed);

test("the helper: the lower of the stored and the saved seats, on a section's room and a meeting's own room; never higher", () => {
  const ds = runDataset(6);
  ds.sections.find((s) => s.section === "B").meetings[0].room = "hbh-1002"; // a meeting in its own room, no seats stored
  const caps = (seats, room = "HBH 1002") => [{ key: "", room, seats }];
  const lowered = withSavedSeatsLowered(ds, caps(2));
  const [a, b] = lowered.sections;
  assert.equal(a.roomCapacity, 2, "the section's room");
  assert.equal(b.meetings[0].roomCapacity, 2, "a meeting the run stored no seats for takes the saved number");
  assert.equal(a.capacity, 6, "a section's limit stays as stored: only the room's seats change");
  assert.equal(ds.sections[0].roomCapacity, 6, "the stored dataset is never changed");
  // a raised capacity, none saved, a placeholder room's number or seats that can't be saved: the SAME object
  const plain = runDataset(6);
  for (const c of [caps(50), caps(6), [], caps(1, "TBA"), caps(0)]) assert.equal(withSavedSeatsLowered(plain, c), plain);
  // PR #141 post-merge: no override, this term's sheet 40 is the seats now, so a run stored at 60 is held to 40
  const built = runDataset(60, { max: 60 });
  const sheet40 = { rooms: [{ room: "HBH 1002", seats: 40 }] };
  assert.equal(withSavedSeatsLowered(built, [], sheet40).sections[0].roomCapacity, 40);
  assert.equal(withSavedSeatsLowered(built, [{ key: "HBH1002", room: "HBH 1002", seats: 60 }], sheet40), built, "an override of 60 keeps the stored 60");
  assert.equal(withSavedSeatsLowered(built, [{ key: "HBH1002", room: "HBH 1002", seats: 30 }], sheet40).sections[0].roomCapacity, 30);
  assert.equal(runSeats(built, [], sheet40).key, "HBH1002=40");
  assert.equal(runSeats(built, [{ key: "HBH1002", room: "HBH 1002", seats: 60 }], sheet40).key, "");
  // PR #153 MEDIUM: another term's sheet must not lower (or raise) this term's file seats
  const files60 = runDataset(60, { max: 60 });
  const other40 = { rooms: [{ room: "HBH 1002", seats: 40 }], termId: "t2" };
  assert.equal(thisTermSheet(other40, "t1"), null);
  assert.equal(thisTermSheet(other40, "t2"), other40);
  assert.equal(withSavedSeatsLowered(files60, [], thisTermSheet(other40, "t1"), files60), files60, "t2's 40 does not lower t1's files of 60");
  assert.equal(withSavedSeatsLowered(files60, [], termSeatsSheet(files60, other40, "t1")), files60, "the helper keeps t1's 60");
  const files40 = runDataset(40, { max: 60 });
  const other100 = { rooms: [{ room: "HBH 1002", seats: 100 }], termId: "t2" };
  assert.equal(withSavedSeatsLowered(built, [], thisTermSheet(other100, "t1"), files40).sections[0].roomCapacity, 40, "t2's 100 must not raise t1's file seats");
  // PR #153 MEDIUM-LOW: cleared override, room not on the workbook, fall back to this term's file seats
  assert.equal(withSavedSeatsLowered(built, [], null, files40).sections[0].roomCapacity, 40);
  assert.equal(withSavedSeatsLowered(built, [{ key: "HBH1002", room: "HBH 1002", seats: 60 }], null, files40), built, "override set: 60");
  // PR #153 LOW 4: occupancy takes the smaller typed file number; the gate keeps the larger
  const mixed = runDataset(60, { max: 60 });
  mixed.rooms = [{ room: "HBH 1002", seats: 40 }];
  assert.equal(fileSeatsSheet(mixed).rooms.find((r) => r.room === "HBH 1002").seats, 40);
  assert.equal(termRoomSeats(mixed, [], null).get("HBH1002"), 60);
  // a room only another term names: the helper fills it; t2's 40 still does not replace t1's 60
  const onlyOther = { rooms: [{ room: "HBH 3000", seats: 30 }, { room: "HBH 1002", seats: 40 }], termId: "t2" };
  const in3000 = runDataset(50, { max: 60 });
  Object.assign(in3000.sections.find((s) => s.section === "A"), { room: "HBH 3000", roomCapacity: 50 });
  in3000.sections.find((s) => s.section === "A").meetings[0] = { ...in3000.sections.find((s) => s.section === "A").meetings[0], room: "HBH 3000", roomCapacity: 50 };
  assert.equal(withSavedSeatsLowered(in3000, [], termSeatsSheet(files60, onlyOther, "t1")).sections.find((s) => s.section === "A").roomCapacity, 30);
  assert.equal(termSeatsSheet(files60, onlyOther, "t1").rooms.find((r) => r.room === "HBH 1002").seats, 60);
});

test("the Dashboard's room figure: a room lowered on the Rooms page below the run's load is flagged; a raised one changes nothing", () => {
  const ds = runDataset(6);
  const rows = fx.assignments(); // 3 in 95-703 A
  const roomEvents = (d) => overMaxFigure(d.sections, rows, d.recordsMax).over.filter((e) => e.kind === "room");
  const openRooms = (d) => roomGroups(groupProblems({ dataset: d, assignments: rows, unplaced: [] })).filter((g) => !g.acknowledged);
  assert.equal(roomEvents(ds).length, 0, "3 in 6 seats as built");
  const lowered = withSavedSeatsLowered(ds, [{ key: "HBH1002", room: "HBH 1002", seats: 2 }]);
  assert.deepEqual(roomEvents(lowered).map((e) => [e.room, e.load, e.capacity]), [["HBH 1002", 3, 2]]);
  assert.equal(openRooms(lowered).length, 1);
  const raised = withSavedSeatsLowered(ds, [{ key: "HBH1002", room: "HBH 1002", seats: 2000 }]);
  assert.equal(roomEvents(raised).length, 0);
  // the Dashboard reads its dataset through the helper with the saved capacities. PR 4a.1: the provider's (no fetch of
  // its own, #141's extra reads gone), and no figure until they are read: "—" while loading or when they can't be read
  // (PR Q's daily database limit included, said on the page), never the run's own seats
  const page = readFileSync(new URL("../app/(app)/page.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(page, /api\.getRoomCaps\(/);
  assert.match(page, /const capsNow = useRoomCapsState\(\);/);
  assert.match(page, /const ds = useMemo\(\(\) => \(stored && capsNow\.caps \? withSavedSeatsLowered\(stored, capsNow\.caps, capsNow\.sheet\) : null\), \[stored, capsNow\.caps, capsNow\.sheet\]\);/);
  // the daily limit (or any failure) said in the words every page uses (seats-now.ts seatsUnreadable)
  assert.match(page, /seatsUnreadable\(capsNow\.error\)/);
});

test("PR 4a review finding 2/4: Results, Exports and Review read the run with the same seats; a report is cached per seats", () => {
  const ds = runDataset(6);
  const rows = fx.assignments(); // 3 in 95-703 A
  const caps = [{ key: "HBH1002", room: "HBH 1002", seats: 2 }];
  const seats = runSeats(ds, caps);
  assert.equal(seats.dataset.sections.find((s) => s.section === "A").roomCapacity, 2);
  assert.equal(seats.key, "HBH1002=2");
  assert.equal(runSeats(ds, [...caps, { key: "HBH9999", room: "HBH 9999", seats: 9 }]).key, "HBH1002=2", "unused overrides are not in the report key");
  // Exports' problem table and its "over capacity" check, and Results' figure, read this dataset: the room is open
  const problems = groupProblems({ dataset: seats.dataset, assignments: rows, unplaced: [] });
  assert.deepEqual(roomGroups(problems).map((g) => [g.id.startsWith("over_max:HBH 1002 · "), g.acknowledged]), [[true, undefined]]);
  // none saved, unreadable, or nothing lower: the run's own dataset, and the report key a version had before
  for (const c of [null, [], [{ key: "HBH1002", room: "HBH 1002", seats: 60 }]]) assert.deepEqual(runSeats(ds, c), { dataset: ds, key: "" });
  assert.deepEqual(runSeats(null, caps), { dataset: null, key: "" });
  assert.equal(reportKey("v7"), "v7");
  assert.equal(reportKey("v7", ""), "v7");
  assert.notEqual(reportKey("v7", seats.key), "v7", "a report read with other seats is another entry");
  const src = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
  // the browser's run data: one dataset, read with the term's saved capacities, for every page that reads a run
  // (PR 4a.1 review: and none until they are read: seats-review.test.mjs)
  const provider = src("../components/AppProvider.tsx");
  assert.match(provider, /const seats = useMemo\(\(\) => runDataSeats\(stored, caps\.caps, caps\.error, caps\.sheet\), \[stored, caps\.caps, caps\.error, caps\.sheet\]\);/);
  const store = src("./store.ts");
  assert.match(store, /termSeatsSheet\(base, roomSheet, term\.id\)/);
  assert.match(store, /termSeatsSheet\(base, onFile\.roomSheet, term\.id\)/);
  assert.match(store, /loadDataset\(term\.id, term\.latestDatasetId\)/);
  assert.match(store, /seatsNowInTx\(tx, t\)/);
  assert.match(store, /termSeatsSheet\(dataset, sheet, t\.id\)/);
  assert.doesNotMatch(store, /const seatsNowDs = restoredDs \? await withSeatsNow/, "restore reads seats once, inside the transaction");
  assert.match(provider, /dataset: seats\.dataset,/);
  assert.match(provider, /api\.getRoomCaps\(capsTermId\)/);
  assert.match(provider, /onRoomCapsSaved\(/);
  assert.match(provider, /if \(sheet === undefined && \(!same \|\| cur\.caps === null\)\) return cur;/);
  assert.match(provider, /error: nextCaps === null && same \? cur\.error : null,/);
  assert.match(provider, /thisTermSheet\(r\.termSheet \?\? r\.roomSheet, capsTermId\)/);
  assert.doesNotMatch(provider, /export function useRoomCapsNow/);
  // a capacity saved in this tab is told to it; a Room capacity workbook on Upload tells the server's file seats
  const api = src("./api.ts");
  for (const fn of ["setRoomCap", "removeRoom", "setRoomCaps"]) assert.match(api, new RegExp(String.raw`export const ${fn} = .*\n\s+told\(t, request<`), fn);
  assert.doesNotMatch(api, /"termSheet" in r/);
  assert.match(api, /if \(r\.termSheet !== undefined\) roomCapsSaved\(t, undefined, r\.termSheet\)/);
  assert.match(store, /roomsStore\?\.seatsChanged\(tx, live\)/);
  assert.match(store, /else if \(!derived\) \{/);
  // Results (and the Grid, Review) cache a report per version and seats
  const shared = src("../app/(app)/results/shared.tsx");
  assert.match(shared, /const key = reportKey\(version\.id, seatsKey\);/);
  assert.match(shared, /peekReport\(shownKey\)/);
  // Review: its move preview and move read useRunData's dataset; a move's report is cached under the same seats, and
  // the new version's cached run data keeps the stored dataset
  const review = src("../app/(app)/review/page.tsx");
  assert.doesNotMatch(review, /withSavedSeatsLowered|getRoomCaps|seated/);
  assert.match(review, /engine\("preview_move", \{\n\s+dataset,/);
  assert.match(review, /loaded=\{\{ term, run, version, dataset, report \}\}/);
  assert.match(review, /primeReport\(reportKey\(res\.version\.id, seatsKey\), report\)/);
  assert.match(review, /dataset: storedDataset,/);
  // Exports: the run on screen through useRunData; the FINAL run's program files with the same seats
  const exports = src("../app/(app)/exports/page.tsx");
  assert.match(exports, /const \{ run, version, dataset, storedDataset, seatsKey, seats, loading, error, refresh \} = useRunData\(\);/);
  // PR 4a.1: keyed by the seats too, so the checks run again once the Rooms page's seats arrive
  assert.ok(exports.includes("<Exports key={`${term.id}/${version.id}/${seatsKey}`}"), "Exports is keyed by the seats");
  assert.match(exports, /dataset: runSeats\(got\.dataset, caps, sheet\)\.dataset \?\? got\.dataset/);
});

test("PR #153: a workbook save tells the tab the new sheet and leaves the overrides it already holds", async () => {
  const { onRoomCapsSaved, roomCapsSaved } = await import("./room-caps-signal.ts");
  const seen = [];
  const off = onRoomCapsSaved((t, caps, sheet) => seen.push({ t, caps, sheet }));
  const sheet = (seats, filename) => ({ rooms: [{ room: "HBH 1002", seats }], filename, termId: "t1", termName: "", datasetId: "d1", uploadedBy: "", uploadedAt: "" });
  roomCapsSaved("t1", [{ key: "HBH1002", room: "HBH 1002", seats: 60 }], sheet(40, "a.xlsx"));
  roomCapsSaved("t1", undefined, sheet(30, "b.xlsx"));
  off();
  assert.equal(seen.length, 2);
  assert.equal(seen[0].caps[0].seats, 60);
  assert.equal(seen[0].sheet.rooms[0].seats, 40);
  assert.equal(seen[1].caps, undefined, "Upload does not wipe the Rooms page overrides");
  assert.equal(seen[1].sheet.rooms[0].seats, 30);
  assert.equal(seen[1].sheet.filename, "b.xlsx");
});

test("PR #153: a Rooms-page clear told before GET /rooms lands still carries the sheet", async () => {
  seedTermSeats({ fileSeats: 40, stored: 40, occupancy: 3, sheet: SHEET_40 });
  const saved = await fx.call(roomsRoute, "PATCH", { email: fx.ERIN, params: { termId: "t1" }, body: { room: "HBH 1002", seats: 60 } }, env);
  assert.equal(saved.status, 200, saved.text);
  assert.equal(seatsOf(saved.json.roomSheet), 40, "a capacity save still answers the sheet");
  const cleared = await fx.call(roomsRoute, "PATCH", { email: fx.ERIN, params: { termId: "t1" }, body: { room: "HBH 1002", seats: null } }, env);
  assert.equal(cleared.status, 200, cleared.text);
  assert.deepEqual(cleared.json.roomCaps, []);
  assert.equal(seatsOf(cleared.json.roomSheet), 40, "clearing the override still answers the sheet");
  const got = await fx.call(roomsRoute, "GET", { email: fx.ERIN, params: { termId: "t1" } }, env);
  assert.equal(seatsOf(got.json.termSheet), 40);
});

// 2026-11-20 (re-pinned once; these saves were refused before): a person's own save into the lowered room is asked,
// with the seats now in the key, saved once that key is named, and recorded.
test("a save that adds a student to a room lowered below the run's load is asked about the room with the seats now; an unrelated save is not", async () => {
  fresh({ saved: 2 }); // 3 in HBH 1002, now 2 seats on the Rooms page
  const key = assertRoomAsked(await move("v1", "x00000003", "95-703 A"), 4, 2);
  assert.equal(head(), "v1", "nothing written");
  // a key with the run's own stored seats (6) is not what was shown: asked again
  assertRoomAsked(await move("v1", "x00000003", "95-703 A", { confirmOverRoom: ["HBH 1002 · 95-703 A 4/6"] }), 4, 2);
  // a hand batch (an override) the same way
  const batch = await fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: {
    kind: "batch", baseVersionId: "v1", reason: "override", actions: [{ kind: "override", andrewId: "x00000003", course: "95-703", to: "95-703 A" }] } }, env);
  assertRoomAsked(batch, 4, 2);
  assert.equal(head(), "v1");
  // named with the seats now: saved and recorded
  const yes = await move("v1", "x00000003", "95-703 A", { confirmOverRoom: key });
  assert.equal(yes.status, 201, yes.text);
  assert.deepEqual(confirmedRooms(), [["HBH 1002 · 95-703 A 4/2"]]);
  fresh({ saved: 2 });
  // the room was already past its new number before the edit: a save that adds nobody to it is saved (both sides of
  // the "grows past" comparison read the same lowered seats)
  const elsewhere = await move("v1", "x00000102", "95-703 C");
  assert.equal(elsewhere.status, 201, elsewhere.text);
  const v2 = head();
  const leaves = await move(v2, "x00000001", "95-703 B"); // a move out of the room
  assert.equal(leaves.status, 201, leaves.text);
  const v3 = head();
  assert.equal(inA(v3), 2);
  // an undo that puts the student back, in this run and as a restore of v2 as a new run, is asked with the 2 seats too
  const undo = await fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "undo", baseVersionId: v3 } }, env);
  const undoKey = assertRoomAsked(undo, 3, 2, { close: "Undo anyway?" });
  const asRun = await fx.call(restoreRoute, "POST", { email: fx.ERIN, params: r1, body: { baseRunId: "r1", fromVersionId: v2 } }, env);
  assertRoomAsked(asRun, 3, 2, { close: "Restore anyway?" });
  assert.equal(head(), v3, "nothing written");
  const undone = await fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "undo", baseVersionId: v3, confirmOverRoom: undoKey } }, env);
  assert.equal(undone.status, 201, undone.text);
  assert.deepEqual(confirmedRooms("undo"), [["HBH 1002 · 95-703 A 3/2"]]);
});

test("PR #141 review: a room lowered between the save's first read and its transaction is still held to (read inside the transaction)", async () => {
  fresh(); // 3 in HBH 1002 with 6 seats stored; nothing saved on the Rooms page yet
  const { adminDb } = await import("./firebaseAdmin.ts");
  const db = adminDb();
  const real = db.runTransaction;
  // the Rooms page lowers HBH 1002 to 2 after withSeatsNow read the workspace and before the save's transaction runs
  db.runTransaction = function (fn, opts) {
    setSaved(2);
    return real.call(this, fn, opts);
  };
  try {
    // 2026-11-20 (re-pinned once): asked with the 2 seats read inside the transaction; a key made from the 6 seats the
    // page still showed answers nothing
    const key = assertRoomAsked(await move("v1", "x00000003", "95-703 A"), 4, 2);
    assertRoomAsked(await move("v1", "x00000003", "95-703 A", { confirmOverRoom: ["HBH 1002 · 95-703 A 4/6"] }), 4, 2);
    assert.equal(head(), "v1", "nothing written");
    const yes = await move("v1", "x00000003", "95-703 A", { confirmOverRoom: key });
    assert.equal(yes.status, 201, yes.text);
    assert.deepEqual(confirmedRooms(), [["HBH 1002 · 95-703 A 4/2"]]);
  } finally {
    db.runTransaction = real;
  }
});

test("a raised capacity never raises the run's stored seats", async () => {
  fresh({ stored: 4, saved: 50 }); // built with 4 seats; the Rooms page now says 50
  const fourth = await move("v1", "x00000003", "95-703 A");
  assert.equal(fourth.status, 201, fourth.text);
  assert.equal(inA(head()), 4);
  // 2026-11-20: asked (refused before), and with the run's stored 4 seats in the key, never the raised 50
  const fifth = await move(head(), "x00000004", "95-703 A");
  assertRoomAsked(fifth, 5, 4);
  // a confirm saves the student and raises nothing: the room still has the 4 seats the run was built with
  const yes = await move(head(), "x00000004", "95-703 A", { confirmOverRoom: fifth.json.pushed });
  assert.equal(yes.status, 201, yes.text);
  assert.equal(ungz(env.db.read("terms/t1/datasets/ds1").blob).sections.find((s) => s.course === "95-703" && s.section === "A").roomCapacity, 4);
  assertRoomAsked(await move(head(), "x00000102", "95-703 A"), 6, 4);
  // none saved: the stored number, as before
  fresh({ stored: 4 });
  assert.equal((await move("v1", "x00000003", "95-703 A")).status, 201);
  assertRoomAsked(await move(head(), "x00000004", "95-703 A"), 5, 4);
});

/** The workspace's Room capacity sheet as rooms-store keeps it: HBH 1002 with 40 seats. */
const SHEET_40 = {
  rooms: [{ room: "HBH 1002", seats: 40 }],
  filename: "Room_Capacity.xlsx",
  termId: "t1",
  termName: "Fall 2027",
  datasetId: "ds1",
  uploadedBy: fx.ERIN,
  uploadedAt: "2026-11-10T15:00:00.000Z",
};
const OVERRIDE_60 = { HBH1002: { room: "HBH 1002", seats: 60, updatedBy: fx.ERIN, updatedAt: "2026-11-10T15:00:00.000Z" } };
/** Latest files (`ds1`) at `fileSeats`; the run stored on a derived dataset when its seats differ. `occupancy` already
 *  in HBH 1002 (3 placed + the rest enrolled). */
function seedTermSeats({ fileSeats, stored, occupancy, sheet = null, caps = {}, filesHaveRoomRow = true } = {}) {
  env = installTestFirestore();
  fx.seedWorld(env);
  const extras = { max: 60, enrolled: occupancy - 3 };
  const files = runDataset(fileSeats, extras);
  if (filesHaveRoomRow) files.rooms = [{ room: "HBH 1002", seats: fileSeats }];
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(files), derived: false });
  if (stored !== fileSeats) {
    env.seed("terms/t1/datasets/dsRun", {
      blob: gz(runDataset(stored, extras)),
      importReport: { errors: [], warnings: [] },
      inputs: {},
      derived: true,
      baseDatasetId: "ds1",
      uploadedBy: fx.ERIN,
      uploadedAt: "2026-11-10T15:00:00.000Z",
    });
    env.seed("terms/t1/runs/r1", { ...env.db.read("terms/t1/runs/r1"), datasetId: "dsRun" });
  }
  env.seed("workspaces/ws1", { ...env.db.read("workspaces/ws1"), roomSheet: sheet, roomCaps: caps });
  for (const e of [fx.ERIN, fx.ED, fx.SUPER]) forgetNoAccess(e);
}
const markFinal = (extra = {}) => fx.call(runRoute, "PATCH", { email: fx.ERIN, params: r1, body: { status: "final", baseVersionId: head(), ...extra } }, env);
/** 2026-11-19 (build plan 8.2): Mark final with HBH 1002 at 41 / 40 asks (400 over_room, the room named with how far
 *  over), writes nothing, and goes through once the room is named, recording it with the numbers at the commit. */
async function finalAsksAboutTheRoom() {
  const label = "HBH 1002 · 95-703 A";
  const asked = await markFinal();
  assert.equal(asked.status, 400, asked.text);
  assert.deepEqual(asked.json, {
    error: "HBH 1002 has 41 students at the same moment and it has 40 seats, 1 over (95-703 A). Mark final anyway? The files still say OVER ROOM.",
    code: "over_room",
    pushed: [`${label} 41/40`],
  });
  assert.equal(env.db.read("terms/t1/runs/r1").status, "draft", "nothing written");
  const ok = await markFinal({ confirmOverRoom: asked.json.pushed });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(env.db.read("terms/t1/runs/r1").status, "final");
  const row = env.db.list("terms/t1/audit").find((e) => e.action === "run_finalized");
  assert.deepEqual(row.meta.overRoomConfirmed, ["HBH 1002 · 95-703 A 41/40"], "the seats now (40), never the run's own 60");
}
const roomsRoute = await import(new URL("../app/api/terms/[termId]/rooms/route.ts", import.meta.url).href);
const seatsOf = (sheet, room = "HBH 1002") =>
  (sheet?.rooms ?? []).find((r) => r.room.replace(/[^A-Za-z0-9]/g, "").toUpperCase() === room.replace(/[^A-Za-z0-9]/g, "").toUpperCase())?.seats;

test("PR #141 post-merge: clearing a 60 override falls back to this term's 40; a save of 41 and Mark final each ask about the room", async () => {
  // latest files 40, run stored 60; the 60 override is still saved: 41 in 60 is allowed
  seedTermSeats({ fileSeats: 40, stored: 60, occupancy: 40, sheet: SHEET_40, caps: OVERRIDE_60 });
  const withOverride = await move("v1", "x00000003", "95-703 A");
  assert.equal(withOverride.status, 201, withOverride.text);
  // same numbers after the override is cleared: 41 in 40 is refused (sheet-only)
  seedTermSeats({ fileSeats: 40, stored: 60, occupancy: 40, sheet: SHEET_40 });
  // 2026-11-20 (re-pinned once; refused before): asked with the 40 seats in the key, saved once named, recorded
  const into = await move("v1", "x00000003", "95-703 A");
  const key = assertRoomAsked(into, 41, 40);
  assert.equal(head(), "v1", "nothing written");
  assertRoomAsked(await move("v1", "x00000003", "95-703 A", { confirmOverRoom: ["HBH 1002 · 95-703 A 41/60"] }), 41, 40);
  const yes = await move("v1", "x00000003", "95-703 A", { confirmOverRoom: key });
  assert.equal(yes.status, 201, yes.text);
  assert.deepEqual(confirmedRooms(), [["HBH 1002 · 95-703 A 41/40"]]);
  // 41 already in the room after the clear: Mark final reads the 40 and asks about the room (2026-11-19: a question,
  // answered by the room's label; before, a refusal)
  seedTermSeats({ fileSeats: 40, stored: 60, occupancy: 41, sheet: SHEET_40 });
  await finalAsksAboutTheRoom();
});

test("PR #153 MEDIUM: another term's workbook of 40 does not lower t1's file seats of 60; 41 saves and Mark final passes", async () => {
  const other = { ...SHEET_40, termId: "t2", termName: "Fall 2026", datasetId: "ds2" };
  seedTermSeats({ fileSeats: 60, stored: 60, occupancy: 40, sheet: other });
  const got = await fx.call(roomsRoute, "GET", { email: fx.ERIN, params: { termId: "t1" } }, env);
  assert.equal(seatsOf(got.json.termSheet), 60, "GET termSheet is t1's files, not t2's workbook");
  assert.equal(seatsOf(got.json.roomSheet), 40, "the workspace sheet is t2's 40");
  const into = await move("v1", "x00000003", "95-703 A");
  assert.equal(into.status, 201, into.text);
  assert.equal(inA(head()), 4);
  seedTermSeats({ fileSeats: 60, stored: 60, occupancy: 41, sheet: other });
  const final = await markFinal();
  assert.equal(final.status, 200, final.text);
  assert.equal(env.db.read("terms/t1/runs/r1").status, "final");
});

test("PR #153 MEDIUM-LOW: clearing an override for a room not on the workbook falls back to this term's file seats", async () => {
  const otherRoom = { ...SHEET_40, rooms: [{ room: "HBH 7777", seats: 12 }] };
  // override still saved: 41 in 60 is allowed
  seedTermSeats({ fileSeats: 40, stored: 60, occupancy: 40, sheet: otherRoom, caps: OVERRIDE_60, filesHaveRoomRow: false });
  assert.equal((await move("v1", "x00000003", "95-703 A")).status, 201);
  // cleared: file-only 40, room not on the workbook
  seedTermSeats({ fileSeats: 40, stored: 60, occupancy: 40, sheet: otherRoom, filesHaveRoomRow: false });
  // 2026-11-20 (re-pinned once; refused before): asked with the 40 seats in the key, saved once named, recorded
  const into = await move("v1", "x00000003", "95-703 A");
  const key = assertRoomAsked(into, 41, 40);
  assert.equal(head(), "v1", "nothing written");
  assertRoomAsked(await move("v1", "x00000003", "95-703 A", { confirmOverRoom: ["HBH 1002 · 95-703 A 41/60"] }), 41, 40);
  const yes = await move("v1", "x00000003", "95-703 A", { confirmOverRoom: key });
  assert.equal(yes.status, 201, yes.text);
  assert.deepEqual(confirmedRooms(), [["HBH 1002 · 95-703 A 41/40"]]);
  seedTermSeats({ fileSeats: 40, stored: 60, occupancy: 41, sheet: otherRoom, filesHaveRoomRow: false });
  await finalAsksAboutTheRoom(); // the file's 40 is what Mark final reads and records
});

test("PR #153 MEDIUM: clearing an override on a room only another term names falls back to that workbook's number", async () => {
  const other = {
    rooms: [{ room: "HBH 3000", seats: 30 }],
    filename: "t2.xlsx",
    termId: "t2",
    termName: "Fall 2026",
    datasetId: "ds2",
    uploadedBy: fx.ERIN,
    uploadedAt: "2026-11-10T15:00:00.000Z",
  };
  const cap50 = { HBH3000: { room: "HBH 3000", seats: 50, updatedBy: fx.ERIN, updatedAt: "2026-11-10T15:00:00.000Z" } };
  const seed = (caps) => {
    env = installTestFirestore();
    fx.seedWorld(env);
    const files = runDataset(6, { max: 60 });
    env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(files), derived: false });
    const stored = runDataset(50, { max: 60, enrolled: 37 });
    const a = stored.sections.find((s) => s.course === "95-703" && s.section === "A");
    Object.assign(a, { room: "HBH 3000", roomCapacity: 50 });
    a.meetings[0] = { ...a.meetings[0], room: "HBH 3000", roomCapacity: 50 };
    stored.rooms = [{ room: "HBH 3000", seats: 50 }];
    env.seed("terms/t1/datasets/dsRun", {
      blob: gz(stored),
      importReport: { errors: [], warnings: [] },
      inputs: {},
      derived: true,
      baseDatasetId: "ds1",
      uploadedBy: fx.ERIN,
      uploadedAt: "2026-11-10T15:00:00.000Z",
    });
    env.seed("terms/t1/runs/r1", { ...env.db.read("terms/t1/runs/r1"), datasetId: "dsRun" });
    env.seed("workspaces/ws1", { ...env.db.read("workspaces/ws1"), roomSheet: other, roomCaps: caps });
    for (const e of [fx.ERIN, fx.ED, fx.SUPER]) forgetNoAccess(e);
  };
  seed(cap50);
  const got = await fx.call(roomsRoute, "GET", { email: fx.ERIN, params: { termId: "t1" } }, env);
  assert.equal(seatsOf(got.json.termSheet, "HBH 3000"), 30, "GET termSheet fills a room only t2 names");
  assert.equal((await move("v1", "x00000003", "95-703 A")).status, 201, "41 in the override of 50");
  seed({});
  const into = await move("v1", "x00000003", "95-703 A");
  // 2026-11-20 (re-pinned once; refused before): asked with the workbook's 30 seats in the key
  assertRoomAsked(into, 41, 30, { room: "HBH 3000" });
  assert.equal(head(), "v1", "nothing written");
});

test("PR #153 MEDIUM-LOW: GET /rooms does not treat a failed dataset read as no files", async () => {
  seedTermSeats({ fileSeats: 60, stored: 60, occupancy: 3, sheet: { ...SHEET_40, termId: "t2" } });
  const proto = Object.getPrototypeOf(env.db.doc("terms/t1/datasets/ds1"));
  const get = proto.get;
  proto.get = async function () {
    if (this.path === "terms/t1/datasets/ds1") throw Object.assign(new Error("14 UNAVAILABLE: stand-in outage"), { code: 14 });
    return get.call(this);
  };
  try {
    const r = await fx.call(roomsRoute, "GET", { email: fx.ERIN, params: { termId: "t1" } }, env);
    assert.ok(r.status >= 500, r.text);
    assert.notEqual(r.status, 200);
  } finally {
    proto.get = get;
  }
});

// ---------- PR 4a review finding 1: Ask plans with the seats its Apply is checked against ----------
const askRoute = await import(new URL("../app/api/assistant/ask/route.ts", import.meta.url).href);
const askPlan = async (request) => {
  const r = await fx.call(askRoute, "POST", { email: fx.ERIN, body: { request, termId: "t1", runId: "r1", versionId: head() } }, env);
  assert.equal(r.status, 200, r.text);
  return r.json;
};
const applyPlan = (plan, request) =>
  fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "batch", baseVersionId: plan.baseVersionId, reason: `Ask: ${request}`, actions: plan.rows.flatMap((x) => x.actions), via: "ask", plan: { id: plan.id, request, intents: plan.intents } } }, env);

test("Ask plans with the lowered seats: a move into the lowered room is skipped as full, never a card Apply refuses as a mismatch", async () => {
  fresh({ saved: 2 }); // 3 in HBH 1002, now 2 seats on the Rooms page
  const into = await askPlan("move x00000003 95-703 to A");
  assert.equal(into.plan?.rows?.length ?? 0, 0, "no row puts a 4th student in a 2-seat room");
  assert.match(JSON.stringify(into), /95-703 A is full \(3 \/ 2/);
  // a plan elsewhere is made and applied on the same seats (the server expands it again on the lowered dataset)
  const elsewhere = await askPlan("move x00000102 95-703 to C");
  assert.equal(elsewhere.plan.rows.length, 1, JSON.stringify(elsewhere));
  const applied = await applyPlan(elsewhere.plan, "move x00000102 95-703 to C");
  assert.equal(applied.status, 201, applied.text);
  // none saved: the stored 6 seats, and the move into A is planned and applied as before
  fresh();
  const asBuilt = await askPlan("move x00000003 95-703 to A");
  assert.equal(asBuilt.plan.rows.length, 1, JSON.stringify(asBuilt));
  const ok = await applyPlan(asBuilt.plan, "move x00000003 95-703 to A");
  assert.equal(ok.status, 201, ok.text);
  assert.equal(inA(head()), 4);
});
