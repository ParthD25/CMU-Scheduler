// node --test src/lib/rooms-on-file.test.mjs — 2026-11-05, the owner's upload lifecycle rule, through the REAL routes
// on the in-memory Firestore: a dataset whose rooms came from a Room capacity workbook makes them the workspace's rooms
// on file (workspaces/{w}.roomSheet); every term of the workspace reads them back (GET rooms); rooms reused from the
// store, a derived dataset or a dataset without rooms leave the store alone; an admin takes a room off the rooms on
// file from the Rooms page (PATCH {room, remove: true}), with its chain entry and audit row. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { chain, seqOf, assertChainOk } = await import("./chain-test.mjs");

const rooms = await import(new URL("../app/api/terms/[termId]/rooms/route.ts", import.meta.url).href);
const datasets = await import(new URL("../app/api/terms/[termId]/datasets/route.ts", import.meta.url).href);
const t1 = { termId: "t1" };
const t2 = { termId: "t2" }; // the same workspace, no files yet

function world() {
  const env = installTestFirestore();
  fx.seedWorld(env);
  for (const e of [fx.ERIN, fx.ED, fx.SUPER]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
  return env;
}
const get = (env, email, params = t1) => fx.call(rooms, "GET", { email, params }, env);
const patch = (env, email, body, params = t1) => fx.call(rooms, "PATCH", { email, params, body }, env);
const SHEET = [
  { room: "HBH 1006", seats: 38 },
  { room: "HBH 1002", seats: 63 },
  { room: "HBH A301", seats: 150 },
];
/** The fixture's dataset with a room sheet, as a convert with a Room capacity workbook gives it. */
function roomDataset(sheet = SHEET, mark = "") {
  const d = fx.dataset();
  d.rooms = sheet;
  if (mark) d.sections = d.sections.map((s) => ({ ...s, title: `${s.title} ${mark}` })); // another dataset id
  return d;
}
const upload = (env, body, email = fx.ERIN, params = t1) => fx.call(datasets, "POST", { email, params, body }, env);
const dsBody = (dataset, extra = {}) => ({ dataset, importReport: { errors: [], warnings: [] }, inputs: {}, ...extra });

test("the first upload with a Room capacity workbook fills the workspace's rooms on file; every term of the workspace reads them", async () => {
  const env = world();
  const before = await get(env, fx.ED);
  assert.equal(before.status, 200, before.text);
  assert.equal(before.json.roomSheet, null, "nothing on file yet: the first setup");
  const since = seqOf(env);

  const up = await upload(env, dsBody(roomDataset(), { roomSheet: { filename: "Room_Capacity_F27.xlsx" } }));
  assert.equal(up.status, 201, up.text);
  const stored = env.db.read("workspaces/ws1").roomSheet;
  assert.deepEqual(stored.rooms, SHEET);
  assert.equal(stored.filename, "Room_Capacity_F27.xlsx");
  assert.deepEqual([stored.termId, stored.termName, stored.datasetId, stored.uploadedBy], ["t1", "Fall 2027", up.json.datasetId, fx.ERIN]);
  assert.ok(Date.parse(stored.uploadedAt) > 0);

  // the term it was uploaded with and another term of the workspace both read it (the convert reuses it)
  for (const params of [t1, t2]) {
    const r = await get(env, fx.ED, params);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.roomSheet.rooms, SHEET);
    assert.equal(r.json.roomSheet.termName, "Fall 2027");
    assert.deepEqual(r.json.roomCaps, [], "an upload never writes a saved capacity");
  }
  // the chain's import entry and the term's audit row say the rooms went on file
  const entry = chain(env).filter((e) => e.seq > since).find((e) => e.type === "data.import");
  assert.equal(entry.details.roomsOnFile, 3);
  assert.equal(entry.details.roomSheetFile, "Room_Capacity_F27.xlsx");
  const row = env.db.list("terms/t1/audit").find((a) => a.action === "dataset_uploaded" && a.meta?.datasetId === up.json.datasetId);
  assert.equal(row.meta.roomsOnFile, 3);
  // PR #153: a new workbook bumps the seats counter of each live term of the workspace (t1, t2, tpast)
  assert.equal(env.db.read("term_live/t1").seats, 1);
  assert.equal(env.db.read("term_live/t2").seats, 1);
  assert.equal(env.db.read("term_live/tpast").seats, 1);
  assert.equal(env.db.read("term_live/t9")?.seats, undefined, "a deleted term does not");
  assert.equal(env.db.read("term_live/tother")?.seats, undefined, "another workspace's term does not");
  assertChainOk(env);
});

test("rooms reused from the store, a dataset without rooms, a derived dataset and a sheet with no file name leave the rooms on file alone", async () => {
  const env = world();
  assert.equal((await upload(env, dsBody(roomDataset(), { roomSheet: { filename: "Rooms.xlsx" } }))).status, 201);
  const stored = env.db.read("workspaces/ws1").roomSheet;

  // a later term's convert reused the rooms on file: its dataset carries them but names no workbook
  const seatsBeforeReuse = env.db.read("term_live/t2")?.seats ?? 0;
  const reused = await upload(env, dsBody(roomDataset(SHEET, "spring")), fx.ERIN, t2);
  assert.equal(reused.status, 201, reused.text);
  assert.deepEqual(env.db.read("workspaces/ws1").roomSheet, stored, "no `roomSheet` in the body: the store is not touched");
  assert.equal(env.db.read("term_live/t2")?.seats ?? 0, seatsBeforeReuse + 1, "reusing the rooms on file still bumps this term: latestDatasetId changed");
  assert.ok("termSheet" in reused.json, "a non-derived upload always answers termSheet");
  // ...even when an admin removed a room in between (the reuse must never put it back)
  assert.equal((await patch(env, fx.ERIN, { room: "HBH A301", remove: true })).status, 200);
  const trimmed = env.db.read("workspaces/ws1").roomSheet;
  assert.deepEqual(trimmed.rooms.map((r) => r.room), ["HBH 1006", "HBH 1002"]);
  assert.equal((await upload(env, dsBody(roomDataset(SHEET, "spring 2")), fx.ERIN, t2)).status, 201);
  assert.deepEqual(env.db.read("workspaces/ws1").roomSheet, trimmed);

  // no rooms on the dataset: nothing to put on file, whatever the body says
  const bare = fx.dataset();
  bare.sections = bare.sections.map((s) => ({ ...s, title: `${s.title} bare` }));
  assert.equal((await upload(env, dsBody(bare, { roomSheet: { filename: "Rooms.xlsx" } }), fx.ERIN, t2)).status, 201);
  assert.deepEqual(env.db.read("workspaces/ws1").roomSheet, trimmed);

  // a derived dataset (the build's own) never writes the store
  const latest = env.db.read("terms/t1").latestDatasetId;
  const seatsBeforeDerived = env.db.read("term_live/t1")?.seats ?? 0;
  const derived = await upload(env, dsBody(roomDataset([{ room: "HBH 9999", seats: 5 }]), { derived: true, baseDatasetId: latest, roomSheet: { filename: "Rooms.xlsx" } }));
  assert.equal(derived.status, 201, derived.text);
  assert.deepEqual(env.db.read("workspaces/ws1").roomSheet, trimmed);
  assert.equal(env.db.read("term_live/t1")?.seats ?? 0, seatsBeforeDerived, "a derived dataset does not bump seats");

  // a body that names a file wrongly is refused before anything is written
  assert.equal((await upload(env, dsBody(roomDataset(SHEET, "bad"), { roomSheet: { filename: 7 } }))).status, 400);
  assert.equal((await upload(env, dsBody(roomDataset(SHEET, "bad"), { roomSheet: "Rooms.xlsx" }))).status, 400);
  assert.deepEqual(env.db.read("workspaces/ws1").roomSheet, trimmed);
  assertChainOk(env);
});

test("a new workbook replaces the rooms on file; a saved capacity is kept beside them", async () => {
  const env = world();
  assert.equal((await patch(env, fx.ERIN, { room: "HBH 1006", seats: 30 })).status, 200);
  assert.equal((await upload(env, dsBody(roomDataset(), { roomSheet: { filename: "Rooms 2027.xlsx" } }))).status, 201);
  const next = [{ room: "HBH 1006", seats: 40 }, { room: "HBH 2001", seats: 24 }];
  const seatsBefore = env.db.read("term_live/t2")?.seats ?? 0;
  const up = await upload(env, dsBody(roomDataset(next, "2028"), { roomSheet: { filename: "Rooms 2028.xlsx" } }), fx.ERIN, t2);
  assert.equal(up.status, 201, up.text);
  const stored = env.db.read("workspaces/ws1").roomSheet;
  assert.deepEqual(stored.rooms, next, "the workbook is the whole list again");
  assert.deepEqual([stored.filename, stored.termId, stored.termName], ["Rooms 2028.xlsx", "t2", "Fall 2026"]);
  const r = await get(env, fx.ED);
  assert.deepEqual(r.json.roomCaps.map((c) => [c.room, c.seats]), [["HBH 1006", 30]], "the edit wins over both sheets until cleared");
  assert.equal(env.db.read("term_live/t2").seats, seatsBefore + 1, "the replacement workbook bumps seats so open tabs re-read the sheet");
});

test("an admin takes a room off the rooms on file: one chain entry, one audit row, the saved capacity cleared with it", async () => {
  const env = world();
  assert.equal((await upload(env, dsBody(roomDataset(), { roomSheet: { filename: "Rooms.xlsx" } }))).status, 201);
  assert.equal((await patch(env, fx.ERIN, { room: "HBH 1002", seats: 50 })).status, 200);
  const since = seqOf(env);
  const writes = env.db.writes;

  const removed = await patch(env, fx.ERIN, { room: "hbh-1002", remove: true });
  assert.equal(removed.status, 200, removed.text);
  assert.deepEqual(removed.json.roomSheet.rooms.map((r) => r.room), ["HBH 1006", "HBH A301"]);
  assert.deepEqual(removed.json.roomCaps, [], "its saved capacity went with it");
  assert.deepEqual(removed.json.sectionMax, {});
  assert.equal(env.db.read("workspaces/ws1").roomSheet.filename, "Rooms.xlsx", "the rest of the record is kept");
  const entries = chain(env).filter((e) => e.seq > since);
  assert.deepEqual(entries.map((e) => [e.type, e.target, e.details]), [
    ["settings.room_removed", { workspaceId: "ws1", termId: "t1" }, { room: "HBH 1002", onFile: 63, saved: 50 }],
  ]);
  const row = env.db.list("terms/t1/audit").find((a) => a.action === "room_removed");
  assert.deepEqual(row.meta, { room: "HBH 1002", onFile: 63, saved: 50, scope: "workspace", workspaceId: "ws1" });
  // PR 4a.1: and the seats counter of each live term of the workspace (t1, t2, tpast; t9 is deleted, tother another's)
  assert.equal(env.db.writes, writes + 4 + 3, "the workspace, the chain entry and its head, the audit row, three term_live bumps");
  assert.equal(env.db.read("term_live/t2").seats, 3, "another live term of the workspace hears of it (the workbook, the save of 50, then this)");
  assert.equal(env.db.read("term_live/t9")?.seats, undefined, "a deleted term does not");
  assert.equal(env.db.read("term_live/tother")?.seats, undefined, "another workspace's term does not");

  // a room neither on file nor saved: nothing written, nothing logged
  const w2 = env.db.writes;
  assert.equal((await patch(env, fx.ERIN, { room: "HBH 7777", remove: true })).status, 200);
  assert.equal(env.db.writes, w2);
  assert.equal(seqOf(env), since + 1);

  // the last room gone: no rooms on file, the first-setup gate asks for a workbook again
  assert.equal((await patch(env, fx.ERIN, { room: "HBH 1006", remove: true })).status, 200);
  const last = await patch(env, fx.ERIN, { room: "HBH A301", remove: true });
  assert.equal(last.json.roomSheet, null);
  assert.equal((await get(env, fx.ED)).json.roomSheet, null);
  assertChainOk(env);
});

test("only admins with edit rights remove a room, and the body must say only that", async () => {
  const env = world();
  assert.equal((await upload(env, dsBody(roomDataset(), { roomSheet: { filename: "Rooms.xlsx" } }))).status, 201);
  const since = seqOf(env);
  assert.equal((await patch(env, fx.ED, { room: "HBH 1006", remove: true })).status, 403, "an editor reads, never removes");
  for (const body of [
    { room: "HBH 1006", remove: false },
    { room: "HBH 1006", remove: "yes" },
    { room: "HBH 1006", remove: true, seats: 30 },
    { room: "HBH 1006", remove: true, section: "95-703 A" },
    { rooms: [{ room: "HBH 1006", seats: 30 }], remove: true },
  ]) {
    const r = await patch(env, fx.ERIN, body);
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  for (const room of ["", "--", "R".repeat(81)]) assert.equal((await patch(env, fx.ERIN, { room, remove: true })).status, 400, room);
  assert.equal(seqOf(env), since);
  assert.deepEqual(env.db.read("workspaces/ws1").roomSheet.rooms, SHEET);
  // a term of another workspace is not even found
  assert.equal((await patch(env, fx.ERIN, { room: "HBH 1006", remove: true }, { termId: "tother" })).status, 404);
});
