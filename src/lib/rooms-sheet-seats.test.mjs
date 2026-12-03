// node --test src/lib/rooms-sheet-seats.test.mjs — 2026-11-19 (review of #153, LOW 5): a room the term's files name
// without seats takes the term's seats (GET …/rooms `termSheet`) on the dataset a build uses, as the engine seats it
// itself (scheduler/room_moves.py with_sheet_seats). Before, the engine planned to that number but the dataset the run
// was stored on had none, so the save refused the build ("…'s seats are missing from this run's sections") and Build
// again did not help. The pure transform first, then the build through the REAL routes on the in-memory Firestore, and
// a room decision accepted on such a term (the server works the build's dataset out again). Synthetic data.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { parseChainKeys } = await import("./audit-chain.ts");
const { withSheetSeats, termSeatsSheet, roomRows, sectionRows, sectionProblem, normalizeRoom } = await import("./rooms.ts");
const { datasetForBuild, datasetWithChoices } = await import("./build-choices.ts");
const { runRoomsProblem } = await import("./run-rooms.ts");
const { checkRooms } = await import("./build-schedule.ts");
const { camelKeys, snakeKeys } = await import("./wire-keys.ts");
const D = await import("./room-decisions.ts");
const S = await import("./room-decisions-store.ts");
const store = await import("./store.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  rooms: await route("terms/[termId]/rooms"),
  datasets: await route("terms/[termId]/datasets"),
  runs: await route("terms/[termId]/runs"),
  decisions: await route("terms/[termId]/room-decisions"),
};
const python = existsSync(".venv/bin/python") ? ".venv/bin/python" : existsSync(".venv/Scripts/python.exe") ? ".venv/Scripts/python.exe" : "python3";

const mw = (extra = {}) => ({ days: "MW", start: 570, end: 650, ...extra });
const sec = (section, extra) => ({ course: "90-819", section, title: "Synthetic course", units: 12, mini: "F", meetings: [mw()], capacity: 0, enrolled: 0, ...extra });
const ds = (sections, extra = {}) => ({ v: 1, recordsMax: true, sections, students: [], programs: [], exemptions: {}, ...extra });
const cap = (room, seats) => ({ key: normalizeRoom(room), room, seats, updatedBy: "staff@cmu.edu", updatedAt: "2026-11-19T12:00:00Z" });
const NO_PICKS = { items: [], decisions: [] };
// another term's Room capacity workbook, the workspace's rooms on file
const OTHER_TERM = { rooms: [{ room: "HBH 3000", seats: 30 }, { room: "HBH 3001", seats: 12 }, { room: "HBH 1002", seats: 40 }, { room: "TBA", seats: 99 }], termId: "t2", filename: "Room_Capacity.xlsx" };
const seatsOf = (d) => d.sections.map((s) => [s.section, s.roomCapacity ?? null, s.capacity, s.meetings.map((m) => m.roomCapacity ?? null)]);

test("withSheetSeats: a row in a real room with no seats takes the sheet's; a number the files give is never replaced", () => {
  const d = ds([
    sec("A", { capacity: 40, maxEnrollment: 40, room: "HBH 3000" }), // no seats in the files
    sec("B", { capacity: 40, maxEnrollment: 40, room: "hbh-3000", roomCapacity: 0, meetings: [mw(), mw({ days: "F", room: "HBH 3001" }), mw({ days: "T", room: "HBH 3001", roomCapacity: 10 })] }),
    sec("C", { capacity: 60, maxEnrollment: 80, room: "HBH 1002", roomCapacity: 60 }), // the files' 60 stays
    sec("D", { capacity: 20, maxEnrollment: 20, room: "TBA" }), // a placeholder never gets seats
    sec("E", { capacity: 20, maxEnrollment: 20, room: "HBH 9999" }), // no number anywhere
    sec("F", { capacity: 20, maxEnrollment: 20 }), // no room
  ]);
  const before = structuredClone(d);
  const sheet = { rooms: [...OTHER_TERM.rooms, { room: "HBH 3000", seats: 35 }, { room: "POS 151", seats: 0 }] };
  const out = withSheetSeats(d, sheet);
  assert.deepEqual(d, before, "the dataset passed in is never changed");
  // only the seats are filled: the limit is worked out again by withRoomCaps, which runs next
  assert.deepEqual(seatsOf(out), [
    ["A", 30, 40, [null]],
    ["B", 30, 40, [null, 12, 10]],
    ["C", 60, 60, [null]],
    ["D", null, 20, [null]],
    ["E", null, 20, [null]],
    ["F", null, 20, [null]],
  ]);
  for (const i of [2, 3, 4, 5]) assert.equal(out.sections[i], d.sections[i], "an untouched section is the same object");
  assert.equal(out.sections[0].meetings, d.sections[0].meetings);
  assert.equal(out.sections[1].meetings[0], d.sections[1].meetings[0], "a meeting in the section's room carries no seats of its own");
  // nothing to fill: the same object, so a build keeps its dataset id
  assert.equal(withSheetSeats(out, sheet), out, "applied twice: the same object");
  assert.equal(withSheetSeats(d, null), d);
  assert.equal(withSheetSeats(d, undefined), d);
  assert.equal(withSheetSeats(d, { rooms: [] }), d);
  assert.equal(withSheetSeats(d, { rooms: [{ room: "TBA", seats: 99 }, { room: "HBH 1002", seats: 40 }] }), d);
});

test("the build's dataset: the sheet's seats and the limit worked out from them, a saved capacity over them, and the run's room check passes", () => {
  const uploaded = ds([
    sec("A", { capacity: 40, maxEnrollment: 40, room: "HBH 3000" }),
    sec("B", { capacity: 60, maxEnrollment: 80, room: "HBH 1002", roomCapacity: 60, meetings: [mw({ days: "TR" })] }),
  ]);
  const termSheet = termSeatsSheet(uploaded, OTHER_TERM, "t1");
  assert.deepEqual(termSheet.rooms.map((r) => [r.room, r.seats]), [["HBH 1002", 60], ["HBH 3000", 30], ["HBH 3001", 12]], "this term's 60 stays; the other term's workbook fills the rooms it has no number for");
  const rooms = { roomCaps: [], sectionMax: {}, sectionRoom: {}, roomSheet: OTHER_TERM, termSheet };
  const built = datasetForBuild(uploaded, rooms, undefined, NO_PICKS);
  assert.deepEqual(seatsOf(built), [["A", 30, 30, [null]], ["B", 60, 60, [null]]], "HBH 3000: 30 seats, and the limit is the smaller of the max and the room");
  assert.equal(built.sections[1], uploaded.sections[1]);
  // the server's check of the dataset a run is stored on (store.ts checkRunRooms): it refused this build before
  assert.equal(runRoomsProblem(built, uploaded, [], termSheet), null);
  // an older server's answer has no termSheet: nothing is filled, as before
  const older = datasetForBuild(uploaded, { ...rooms, termSheet: undefined }, undefined, NO_PICKS);
  assert.deepEqual(seatsOf(older), [["A", null, 40, [null]], ["B", 60, 60, [null]]]);
  assert.match(runRoomsProblem(older, uploaded, [], termSheet), /HBH 3000's seats are missing from this run's sections/);
  // a saved capacity replaces the number, lower or higher, as for any room
  for (const seats of [25, 45]) {
    const caps = [cap("HBH 3000", seats)];
    const capped = datasetForBuild(uploaded, { ...rooms, roomCaps: caps }, undefined, NO_PICKS);
    assert.deepEqual(seatsOf(capped)[0], ["A", seats, Math.min(40, seats), [null]]);
    assert.equal(runRoomsProblem(capped, uploaded, caps, termSheet), null);
  }
  // a section moved into the room on the Rooms page takes the number too
  const moved = datasetForBuild(uploaded, { ...rooms, sectionRoom: { "90-819 B": { room: "HBH 3000" } } }, undefined, NO_PICKS);
  assert.deepEqual(seatsOf(moved), [["A", 30, 30, [null]], ["B", 30, 30, [null]]]);
  assert.equal(runRoomsProblem(moved, uploaded, [], termSheet, { "90-819 B": { room: "HBH 3000" } }), null);
  // nothing to fill and nothing else to apply: the uploaded dataset itself, so the build keeps its dataset id
  const seated = ds([uploaded.sections[1]]);
  assert.equal(datasetForBuild(seated, { roomCaps: [], sectionMax: {}, sectionRoom: {}, roomSheet: null, termSheet: termSeatsSheet(seated, null, "t1") }, undefined, NO_PICKS), seated);
});

test("the engine seats the same rows the same way (room_moves.with_sheet_seats), and reads the build's dataset as sent", () => {
  const uploaded = ds([
    sec("A", { capacity: 40, maxEnrollment: 40, room: "HBH 3000" }),
    sec("B", { capacity: 40, maxEnrollment: 40, room: "hbh-3000", meetings: [mw({ days: "TR" }), mw({ days: "F", room: "HBH 3001" })] }),
    sec("C", { capacity: 60, maxEnrollment: 80, room: "HBH 1002", roomCapacity: 60, meetings: [mw({ start: 700, end: 780 })] }),
    sec("D", { capacity: 20, maxEnrollment: 20, room: "TBA", meetings: [mw({ start: 800, end: 880 })] }),
    sec("E", { capacity: 0, room: "HBH 3001", meetings: [mw({ start: 900, end: 980 })] }), // no max typed: the room is the limit
  ], { meetingRooms: true });
  const rooms = { roomCaps: [], sectionMax: {}, sectionRoom: {}, roomSheet: OTHER_TERM, termSheet: termSeatsSheet(uploaded, OTHER_TERM, "t1") };
  const built = datasetForBuild(uploaded, rooms, undefined, NO_PICKS);
  assert.deepEqual(seatsOf(built), [["A", 30, 30, [null]], ["B", 30, 30, [null, 12]], ["C", 60, 60, [null]], ["D", null, 20, [null]], ["E", 12, 12, [null]]]);
  // what the build sent before (no seats on those rows; Dataset.rooms carries the rooms on file): the engine seated it
  const unseated = datasetForBuild(uploaded, { ...rooms, termSheet: null }, undefined, NO_PICKS);
  assert.deepEqual(unseated.rooms, built.rooms);
  const code = `import json, sys
from scheduler.webapi import dataset_from_json, dataset_to_json
print(json.dumps([dataset_to_json(dataset_from_json(d))["sections"] for d in json.load(sys.stdin)]))`;
  const out = spawnSync(python, ["-c", code], { input: JSON.stringify([snakeKeys(unseated), snakeKeys(built)]), encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  const [engineSeated, engineRead] = camelKeys(JSON.parse(out.stdout)).map((sections) => seatsOf({ sections }));
  assert.deepEqual(engineSeated, seatsOf(built), "the seats and limits the engine worked out for itself are the ones the build now sends");
  assert.deepEqual(engineRead, seatsOf(built), "and it changes nothing in the dataset as sent");
});

test("a dataset from before round 9: a section with no limit in a filled room takes the room's seats as its limit, as the engine does", () => {
  // no recordsMax and no maxEnrollment anywhere: `capacity` is all the dataset has (0 = no max)
  const legacy = (sections) => ({ v: 1, sections, students: [], programs: [], exemptions: {} });
  const uploaded = legacy([
    sec("A", { capacity: 0, room: "HBH 3000" }), // no max, no seats in the files
    sec("B", { capacity: 60, room: "HBH 1002", roomCapacity: 60, meetings: [mw({ start: 700, end: 780 })] }),
    sec("C", { capacity: 45, room: "hbh-3000", meetings: [mw({ start: 800, end: 880 })] }), // its own limit stays
  ]);
  const before = structuredClone(uploaded);
  const rooms = { roomCaps: [], sectionMax: {}, sectionRoom: {}, roomSheet: OTHER_TERM, termSheet: termSeatsSheet(uploaded, OTHER_TERM, "t1") };
  const built = datasetForBuild(uploaded, rooms, undefined, NO_PICKS);
  assert.deepEqual(seatsOf(built), [["A", 30, 30, [null]], ["B", 60, 60, [null]], ["C", 30, 45, [null]]]);
  assert.deepEqual(uploaded, before, "the dataset passed in is never changed");
  // the engine's own fill of the dataset as it was sent before (no seats on those rows) gives the same rows
  const unseated = datasetForBuild(uploaded, { ...rooms, termSheet: null }, undefined, NO_PICKS);
  const code = `import json, sys
from scheduler.webapi import dataset_from_json, dataset_to_json
print(json.dumps([dataset_to_json(dataset_from_json(d))["sections"] for d in json.load(sys.stdin)]))`;
  const out = spawnSync(python, ["-c", code], { input: JSON.stringify([snakeKeys(unseated), snakeKeys(built)]), encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  const [engineSeated, engineRead] = camelKeys(JSON.parse(out.stdout)).map((sections) => seatsOf({ sections }));
  assert.deepEqual(engineSeated, seatsOf(built), "the limit the engine worked out for itself is the one the build now sends");
  assert.deepEqual(engineRead, seatsOf(built), "and it changes nothing in the dataset as sent");
  // a saved capacity is the limit, as before: the larger 35 is not held to the sheet's 30, the smaller 25 lowers C too
  const saved = (seats) => seatsOf(datasetForBuild(uploaded, { ...rooms, roomCaps: [cap("HBH 3000", seats)] }, undefined, NO_PICKS));
  assert.deepEqual(saved(35), [["A", 35, 35, [null]], ["B", 60, 60, [null]], ["C", 35, 35, [null]]]);
  assert.deepEqual(saved(25), [["A", 25, 25, [null]], ["B", 60, 60, [null]], ["C", 25, 25, [null]]]);
  // the Rooms page shows the same limit
  assert.deepEqual(sectionRows(uploaded, [], {}, {}, rooms.termSheet).map((r) => [r.key, r.roomSeats, r.limit]), [["90-819 A", 30, 30], ["90-819 B", 60, 60], ["90-819 C", 30, 45]]);
  // a dataset that records the max is untouched by this rule: withRoomCaps works its limit out again
  const round9 = ds([sec("A", { capacity: 0, room: "HBH 3000" })]);
  assert.deepEqual(seatsOf(withSheetSeats(round9, rooms.termSheet)), [["A", 30, 0, [null]]]);
});

test("the Rooms page: a section in such a room shows the room's seats and the limit the next build works out", () => {
  const uploaded = ds([sec("A", { capacity: 40, maxEnrollment: 40, room: "HBH 3000" }), sec("B", { capacity: 60, maxEnrollment: 80, room: "HBH 1002", roomCapacity: 60 })]);
  const termSheet = termSeatsSheet(uploaded, OTHER_TERM, "t1");
  const row = (rows) => rows.find((r) => r.key === "90-819 A");
  // without the term's seats (an older server's answer): the max alone, as before
  const plain = row(sectionRows(uploaded, [], {}));
  assert.deepEqual([plain.roomSeats, plain.limit, sectionProblem(plain)], [null, 40, "Room not in the files (seats unknown)"]);
  const seated = row(sectionRows(uploaded, [], {}, {}, termSheet));
  assert.deepEqual([seated.roomSeats, seated.limit, sectionProblem(seated)], [30, 30, "Room smaller than the max (30 < 40)"]);
  const limits = (rows) => Object.fromEntries(rows.map((r) => [r.room, r.sections.map((x) => `${x.key}:${x.limit}`)]));
  assert.deepEqual(limits(roomRows(uploaded, [], undefined, undefined, termSheet)), { "HBH 1002": ["90-819 B:60"], "HBH 3000": ["90-819 A:30"] });
  assert.deepEqual(limits(roomRows(uploaded, [])), { "HBH 1002": ["90-819 B:60"], "HBH 3000": ["90-819 A:40"] });
  // a saved capacity wins here too
  assert.deepEqual(limits(roomRows(uploaded, [cap("HBH 3000", 25)], undefined, undefined, termSheet))["HBH 3000"], ["90-819 A:25"]);
  // review of #157: the Room capacities row says the number its sections are held to (`termSeats`), never as the
  // files' own (`sheetSeats` stays null); a room the files number, a placeholder and an older answer carry none
  const seatsShown = (rows) => Object.fromEntries(rows.map((r) => [r.room, [r.sheetSeats, r.termSeats ?? null]]));
  assert.deepEqual(seatsShown(roomRows(uploaded, [], undefined, undefined, termSheet)), { "HBH 1002": [60, null], "HBH 3000": [null, 30] });
  assert.deepEqual(seatsShown(roomRows(uploaded, [cap("HBH 3000", 25)], undefined, undefined, termSheet))["HBH 3000"], [null, 30]);
  assert.deepEqual(seatsShown(roomRows(uploaded, [])), { "HBH 1002": [60, null], "HBH 3000": [null, null] });
  const tba = ds([sec("A", { capacity: 40, maxEnrollment: 40, room: "TBA" })]);
  assert.deepEqual(seatsShown(roomRows(tba, [], undefined, undefined, OTHER_TERM)), { TBA: [null, null] });
  // the build and the page agree
  const built = datasetForBuild(uploaded, { roomCaps: [], sectionMax: {}, sectionRoom: {}, roomSheet: OTHER_TERM, termSheet }, undefined, NO_PICKS);
  assert.equal(built.sections[0].capacity, seated.limit);
});

// ---------- through the real routes ----------
const t1 = { termId: "t1" };
const SHEET_T2 = { rooms: [{ room: "HBH 3000", seats: 30 }], termId: "t2", termName: "Fall 2026", filename: "Room_Capacity_F26.xlsx", datasetId: "dsX", uploadedBy: fx.ERIN, uploadedAt: "2026-11-18T12:00:00.000Z" };
/** The fixture's term, with 95-703 A in HBH 3000 (no seats in t1's files) and another term's Room capacity workbook,
 *  the workspace's rooms on file, numbering that room 30. */
function world() {
  const env = installTestFirestore();
  fx.seedWorld(env);
  for (const e of [fx.ERIN, fx.ED, fx.SUPER]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
  const files = fx.dataset();
  Object.assign(files.sections[0], { capacity: 40, maxEnrollment: 40, room: "HBH 3000" });
  files.recordsMax = true;
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gzipSync(Buffer.from(JSON.stringify(files))) });
  env.seed("workspaces/ws1", { ...env.db.read("workspaces/ws1"), roomSheet: SHEET_T2 });
  return env;
}
const a703 = (d) => d.sections.find((s) => s.course === "95-703" && s.section === "A");
const call = (env, mod, method, body, email = fx.ERIN) => fx.call(mod, method, { email, params: t1, body }, env);
/** What a build calls on the way (build-choices.ts ChoiceDeps), on the real routes and store reads. */
const deps = (env) => ({
  getChoices: () => store.getChoices("t1"),
  getRoomCaps: async () => (await call(env, R.rooms, "GET")).json,
  getTerm: async () => ({ term: env.db.read("terms/t1") }),
  createDataset: async (_termId, body) => {
    const r = await call(env, R.datasets, "POST", body);
    assert.equal(r.status, 201, r.text);
    return r.json;
  },
});

test("a build in a term whose files name a room without seats, numbered by another term's workbook: saved, with the sheet's seats on the stored section", async () => {
  const env = world();
  const got = (await call(env, R.rooms, "GET")).json;
  assert.deepEqual(got.termSheet.rooms.filter((r) => r.room === "HBH 3000"), [{ room: "HBH 3000", seats: 30 }]);
  const uploaded = (await store.getDataset("t1", "ds1")).dataset;
  assert.equal(a703(uploaded).roomCapacity, undefined);
  const built = await datasetWithChoices("t1", uploaded, "ds1", deps(env));
  assert.notEqual(built.datasetId, "ds1", "a derived dataset: the rooms on file join its room list");
  assert.deepEqual([a703(built.dataset).room, a703(built.dataset).roomCapacity, a703(built.dataset).capacity], ["HBH 3000", 30, 30]);
  // the run the engine's rows are saved as: it was refused ("HBH 3000's seats are missing from this run's sections,
  // so its room can't be checked. Build again."), and building again gave the same dataset
  const run = await call(env, R.runs, "POST", { datasetId: built.datasetId, settings: {}, programs: [], summary: fx.SUMMARY, unplaced: fx.unplaced(), kind: "engine", baseRunId: "r1", source: null, assignments: fx.assignments() });
  assert.equal(run.status, 201, run.text);
  const stored = (await store.getDataset("t1", run.json.run.datasetId)).dataset;
  assert.deepEqual([a703(stored).roomCapacity, a703(stored).capacity, a703(stored).maxEnrollment], [30, 30, 40], "the stored section carries the sheet's seats");
  assert.deepEqual(stored.rooms, [{ room: "HBH 3000", seats: 30 }]);
  // the uploaded files are never changed
  assert.equal(a703((await store.getDataset("t1", "ds1")).dataset).roomCapacity, undefined);
});

test("a room decision accepted on such a term: the server works out the same build dataset as the page", async () => {
  // room-decisions-store.ts roomCheckInputNow runs datasetForBuild on Firestore's own reads and compares the digest of
  // what the engine checked; without the term's seats there, every accept on such a term would be refused as run on
  // other inputs (409)
  const env = world();
  const meta = await store.getDataset("t1", "ds1");
  const head = await store.getVersion("t1", "r1", env.db.read("terms/t1/runs/r1").headVersionId);
  let sent = null;
  await checkRooms(
    { term: { id: "t1", latestDatasetId: "ds1" }, dataset: meta.dataset, head, keepLocks: true, seed: null, programs: [] },
    {
      choices: deps(env),
      engine: async (body) => {
        sent = JSON.parse(JSON.stringify(body));
        return { decisions: [], recommendations: [], unfitRooms: [], problems: [], verdict: {} };
      },
    },
  );
  assert.equal(a703(sent.dataset).roomCapacity, 30, "the room check runs on the seated dataset");
  // the engine's verdict on that request, signed as the engine signs it (room-decisions.test.mjs)
  const decision = { id: D.roomDecisionId("95-703 A", "MW", 540, 620, "F", "HBH 3000"), section: "95-703 A", days: "MW", start: 540, end: 620, mini: "F", fromRoom: "HBH 3000", toRoom: "HBH 2000" };
  const rec = { id: decision.id, ids: [decision.id], rooms: ["HBH 2000"], dependsOn: [], decisions: [decision] };
  const body = {
    v: 1,
    ...sent.stamp,
    locks: sent.locks,
    programs: sent.programs,
    inputDigest: S.roomCheckDigest({ termId: sent.stamp.termId, dataset: sent.dataset, programs: sent.programs, locks: sent.locks, assignments: sent.assignments, unplaced: sent.unplaced, roomDecisions: sent.roomDecisions ?? [] }),
    recommendations: [rec],
  };
  const key = parseChainKeys(process.env.AUDIT_HMAC_KEYS).signing;
  const verdict = { ...body, kid: key.id, sig: S.verdictSig(body, key.key) };
  const r = await call(env, R.decisions, "POST", { action: "accept", verdict, accept: [{ id: rec.id }] }, fx.ED);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(Object.keys(env.db.read("terms/t1").roomDecisions), [decision.id]);
});
