// node --test src/lib/ask-rooms-route.test.mjs — room edits through Ask (2026-11-05), through the REAL routes on the
// in-memory Firestore: POST /api/assistant/ask reads "set HBH 1006 to 40 seats" as a room plan, the card's Apply is the
// Rooms page's own PATCH /api/terms/{t}/rooms (via "ask": the same authorization, validation, settings.room_capacity
// chain entry and room_capacity_changed audit row), and the next build (build-choices.datasetWithChoices, which reads
// the saved capacities through GET …/rooms) caps every section in the room at the new seats. No model key: every
// answer comes from the rules. Synthetic ids only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { chain, seqOf, assertChainOk } = await import("./chain-test.mjs");
const { READ_ONLY_ROOMS } = await import("./rooms.ts");
const { settingsChange } = await import("./changelog-workbook.ts");
const R = await import("./ask-rooms.ts");

const ask = await import(new URL("../app/api/assistant/ask/route.ts", import.meta.url).href);
const rooms = await import(new URL("../app/api/terms/[termId]/rooms/route.ts", import.meta.url).href);
const Rt = {
  datasets: await import(new URL("../app/api/terms/[termId]/datasets/route.ts", import.meta.url).href),
  term: await import(new URL("../app/api/terms/[termId]/route.ts", import.meta.url).href),
  choices: await import(new URL("../app/api/terms/[termId]/choices/route.ts", import.meta.url).href),
};
const t1 = { termId: "t1" };
const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));

/** The fixture's files with 95-703's sections in HBH 1006 (sheet 38, max 50) and 95-891 A in HBH 2010 (20, max 10), as
 *  a round 9 convert gives them; the room sheet also lists HBH 1004 (60), which nothing uses. */
function roomDataset() {
  const d = fx.dataset();
  d.sections = d.sections.map((s) =>
    s.course === "95-703"
      ? { ...s, room: s.section === "B" ? "hbh-1006" : "HBH 1006", roomCapacity: 38, maxEnrollment: 50, capacity: 38 }
      : s.course === "95-891"
        ? { ...s, room: "HBH 2010", roomCapacity: 20, maxEnrollment: 10, capacity: 10 }
        : s,
  );
  d.recordsMax = true;
  d.rooms = [
    { room: "HBH 1006", seats: 38 },
    { room: "HBH 1004", seats: 60 },
  ];
  return d;
}

let env;
function world() {
  env = installTestFirestore(); // clears ANTHROPIC_API_KEY: no model
  fx.seedWorld(env);
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(roomDataset()) });
  for (const e of [fx.ERIN, fx.ED, fx.SUPER]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
  return env;
}
async function post(request, email = fx.ERIN) {
  const r = await fx.call(ask, "POST", { email, body: { request, termId: "t1", runId: "r1", versionId: "v1" } }, env);
  assert.equal(r.status, 200, `${request}: ${r.text}`);
  return r.json;
}
/** What the card's Apply sends (AskRoomSheet.tsx RoomChangesCard.save): the plan's rows, as one batch, via Ask. */
const applyPlan = (plan, email = fx.ERIN) => fx.call(rooms, "PATCH", { email, params: t1, body: { rooms: plan.rows.map((r) => ({ room: r.room, seats: r.action, expect: r.expect })), via: "ask" } }, env);
/** What the card's Undo sends: the saved values back, each guarded by the value Apply wrote. */
const undoApplied = (applied, email = fx.ERIN) => fx.call(rooms, "PATCH", { email, params: t1, body: { rooms: applied.map((c) => ({ room: c.room, seats: c.before, expect: c.after })), via: "ask" } }, env);
const getRooms = (email = fx.ED) => fx.call(rooms, "GET", { email, params: t1 }, env);
const auditRows = () => env.db.list("terms/t1/audit").filter((x) => x.action === "room_capacity_changed");

/** The build's own step (build-choices.datasetWithChoices) on the real routes, as `email` (rooms-route.test.mjs). */
const buildDeps = (email = fx.ERIN) => {
  const ok = (r) => (r.status === 200 || r.status === 201 ? r.json : Promise.reject(new Error(`${r.status} ${r.text.slice(0, 200)}`)));
  return {
    getChoices: async (termId) => ok(await fx.call(Rt.choices, "GET", { email, params: { termId } }, env)),
    createDataset: async (termId, body) => ok(await fx.call(Rt.datasets, "POST", { email, params: { termId }, body }, env)),
    getRoomCaps: async (termId) => ok(await fx.call(rooms, "GET", { email, params: { termId } }, env)),
    getTerm: async (termId) => ok(await fx.call(Rt.term, "GET", { email, params: { termId } }, env)),
  };
};
const limitsOf = (ds) => Object.fromEntries(ds.sections.filter((s) => s.room).map((s) => [`${s.course} ${s.section}`, s.capacity]));

test("'set HBH 1006 to 40 seats': one card from the rules; Apply is the Rooms page's own save, via Ask, logged like one; the next build caps the room's sections at 40", async () => {
  world();
  const since = seqOf(env);
  const r = await post("set HBH 1006 to 40 seats");
  assert.deepEqual([r.error, r.plan, r.source], [null, null, "rules"]);
  assert.equal(r.answer, "HBH 1006: 38 seats → 40 seats (the files say 38; a saved capacity wins, for every term of this workspace). Section limits: 95-703 A 38 → 40, 95-703 B 38 → 40, 95-703 C 38 → 40. Nothing changes until you press Apply; the next Build uses it.");
  const { roomPlan } = r;
  assert.equal(roomPlan.kind, "set");
  assert.equal(roomPlan.canApply, true, "an admin with edit rights");
  assert.equal(roomPlan.intro, r.answer);
  assert.deepEqual(roomPlan.rows.map((x) => [x.key, x.room, x.before, x.after, x.action, x.expect, x.red, x.isNew]), [["HBH1006", "HBH 1006", 38, 40, 40, null, false, false]]);
  // the seats taken come from the working run: 95-703 A and B hold 3 each
  assert.deepEqual(roomPlan.rows[0].sections.map((s) => [s.key, s.limitBefore, s.limitAfter, s.enrolled]), [["95-703 A", 38, 40, 3], ["95-703 B", 38, 40, 3], ["95-703 C", 38, 40, 0]]);
  assert.equal(seqOf(env), since, "a card writes nothing");
  assert.deepEqual((await getRooms()).json.roomCaps, [], "nothing saved until Apply");

  // Apply: the Rooms page's route, one transaction, the chain entry and the audit row both marked via Ask
  const saved = await applyPlan(roomPlan);
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual(saved.json.changed, [{ room: "HBH 1006", before: null, after: 40 }]);
  assert.deepEqual(saved.json.skipped, []);
  assert.deepEqual(saved.json.roomCaps.map((c) => [c.key, c.room, c.seats, c.updatedBy]), [["HBH1006", "HBH 1006", 40, fx.ERIN]]);
  assert.equal(env.db.read("workspaces/ws1").roomCaps.HBH1006.seats, 40, "stored on the workspace, by normalized room");
  assert.deepEqual(chain(env).filter((e) => e.seq > since).map((e) => [e.type, e.target, e.details]), [
    ["settings.room_capacity", { workspaceId: "ws1", termId: "t1" }, { room: "HBH 1006", before: null, after: 40, via: "ask" }],
  ]);
  const audit = auditRows();
  assert.deepEqual(audit.map((x) => [x.actor, x.meta]), [[fx.ERIN, { room: "HBH 1006", before: null, after: 40, via: "ask", scope: "workspace", workspaceId: "ws1" }]]);
  // History and the change log say it came through Ask, as an Ask change to the schedule does
  assert.deepEqual(settingsChange(audit[0]), { what: "Room capacity", change: "HBH 1006: the room sheet's number → 40 seats", detail: "Every term of this workspace · via Ask" });
  assertChainOk(env);
  // the card's words after Apply
  assert.equal(R.savedLine(roomPlan.rows[0]), "Saved HBH 1006: 38 seats → 40 seats. The next Build uses it.");

  // the next build: the saved capacity reaches the derived dataset the engine schedules (the smaller of the max 50 and
  // the room's 40), for every section in the room, both spellings
  const { datasetWithChoices } = await import("./build-choices.ts");
  const built = await datasetWithChoices("t1", roomDataset(), "ds1", buildDeps());
  assert.notEqual(built.datasetId, "ds1", "a derived dataset for the build");
  assert.deepEqual(limitsOf(built.dataset), { "95-703 A": 40, "95-703 B": 40, "95-703 C": 40, "95-891 A": 10 });
  assert.deepEqual(built.dataset.sections.filter((s) => s.course === "95-703").map((s) => s.roomCapacity), [40, 40, 40], "the room's seats as the build sees them");
  // Ask reads the new seats back, and says where they come from
  assert.equal((await post("how many seats does HBH 1006 have")).answer, "HBH 1006: 40 seats (saved capacity; the files say 38). Sections in it this term: 95-703 A (limit 40, max 50, 3 taken), 95-703 B (limit 40, max 50, 3 taken), 95-703 C (limit 40, max 50, 0 taken).");

  // Undo from the card: the saved value goes back (here: cleared), guarded by the value Apply wrote
  const undone = await undoApplied(saved.json.changed);
  assert.equal(undone.status, 200, undone.text);
  assert.deepEqual(undone.json.changed, [{ room: "HBH 1006", before: 40, after: null }]);
  assert.deepEqual((await getRooms()).json.roomCaps, []);
  assert.equal(R.undoneLine(roomPlan.rows[0]), "Undone: HBH 1006 is back at 38 seats. The next Build uses it.");
  assert.deepEqual(limitsOf((await datasetWithChoices("t1", roomDataset(), "ds1", buildDeps())).dataset), { "95-703 A": 38, "95-703 B": 38, "95-703 C": 38, "95-891 A": 10 }, "the build after the undo is back on the files' 38");
});

test("the card's Apply is race-safe: a room someone changed since the preview is skipped and named, never overwritten", async () => {
  world();
  const { roomPlan } = await post("set HBH 1006 to 40 seats");
  assert.equal(roomPlan.rows[0].expect, null);
  // meanwhile an admin saves 45 on the Rooms page
  assert.equal((await fx.call(rooms, "PATCH", { email: fx.ERIN, params: t1, body: { room: "HBH 1006", seats: 45 } }, env)).status, 200);
  const saved = await applyPlan(roomPlan);
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual([saved.json.changed, saved.json.skipped], [[], [{ room: "HBH 1006", now: 45 }]]);
  assert.deepEqual((await getRooms()).json.roomCaps.map((c) => c.seats), [45], "the Rooms page's 45 stands");
  // asked again, the card sees 45 and Apply goes through
  const again = await post("set HBH 1006 to 40 seats");
  assert.deepEqual(again.roomPlan.rows.map((x) => [x.before, x.after, x.expect]), [[45, 40, 45]]);
  assert.deepEqual((await applyPlan(again.roomPlan)).json.changed, [{ room: "HBH 1006", before: 45, after: 40 }]);
});

test("add, remove and clear through Ask: the Rooms page's own rules, each save one chain entry and one audit row via Ask", async () => {
  world();
  const since = seqOf(env);
  // add a room the files don't know
  const add = await post("add room HBH 2008 with 35 seats");
  assert.equal(add.roomPlan.kind, "add");
  assert.deepEqual(add.roomPlan.rows.map((x) => [x.room, x.before, x.after, x.action, x.expect, x.isNew]), [["HBH 2008", null, 35, 35, null, true]]);
  assert.match(add.answer, /^HBH 2008 isn't in this term's files or the saved rooms: this adds it with 35 seats, listed as "Added here" on Rooms/);
  assert.deepEqual((await applyPlan(add.roomPlan)).json.changed, [{ room: "HBH 2008", before: null, after: 35 }]);
  assert.match((await post("what rooms do we have")).answer, /^4 rooms this term \(1 with a saved capacity, 1 added here\):\nHBH 1004: 60 seats · no section this term\nHBH 1006: 38 seats · 95-703 A, 95-703 B, 95-703 C\nHBH 2008: 35 seats \(added here\) · no section this term\nHBH 2010: 20 seats · 95-891 A$/);
  // "add" for a listed room is a resize, said so; "add room" with no seats asks for them; a room from the files can't go
  assert.match((await post("add room HBH 1006 with 45 seats")).answer, /^HBH 1006 is already listed \(38 seats, the files\): its capacity becomes 45 seats/);
  assert.deepEqual((await post("add room HBH 2009")).roomPlan, undefined);
  assert.equal((await post("add room HBH 2009")).answer, "How many seats does HBH 2009 have? Say: add room HBH 2009 with 35 seats.");
  const files = await post("remove room HBH 1006");
  assert.equal(files.roomPlan, undefined);
  assert.equal(files.answer, "HBH 1006 is in this term's files, so it can't be removed: a re-upload would bring it straight back.");
  // remove the added room
  const remove = await post("remove room HBH 2008");
  assert.equal(remove.roomPlan.kind, "remove");
  assert.deepEqual(remove.roomPlan.rows.map((x) => [x.room, x.before, x.after, x.action, x.expect]), [["HBH 2008", 35, null, null, 35]]);
  assert.equal(remove.answer, "Removes HBH 2008 (added here, 35 seats) from the room list; its saved capacity goes with it. Nothing changes until you press Apply.");
  const removed = await applyPlan(remove.roomPlan);
  assert.deepEqual(removed.json.changed, [{ room: "HBH 2008", before: 35, after: null }]);
  assert.deepEqual((await getRooms()).json.roomCaps, []);
  assert.equal((await post("how many seats does HBH 2008 have")).answer, R.roomNotFound("HBH 2008"));
  // set, then clear back to the files
  assert.deepEqual((await applyPlan((await post("set HBH 1006 to 40 seats")).roomPlan)).json.changed, [{ room: "HBH 1006", before: null, after: 40 }]);
  const clear = await post("clear HBH 1006's capacity");
  assert.equal(clear.roomPlan.kind, "clear");
  assert.deepEqual(clear.roomPlan.rows.map((x) => [x.before, x.after, x.action, x.expect]), [[40, 38, null, 40]]);
  assert.equal(clear.answer, "HBH 1006: 40 seats → 38 seats (back to the files' number). Section limits: 95-703 A 40 → 38, 95-703 B 40 → 38, 95-703 C 40 → 38. Nothing changes until you press Apply; the next Build uses it.");
  assert.deepEqual((await applyPlan(clear.roomPlan)).json.changed, [{ room: "HBH 1006", before: 40, after: null }]);
  assert.equal((await post("clear HBH 1006's capacity")).answer, "HBH 1006 has no saved capacity; the files' 38 is in use. Nothing to change.");
  // every save: one chain entry and one audit row, all via Ask
  const entries = chain(env).filter((e) => e.seq > since);
  assert.deepEqual(
    entries.map((e) => [e.type, e.details]),
    [
      ["settings.room_capacity", { room: "HBH 2008", before: null, after: 35, via: "ask" }],
      ["settings.room_capacity", { room: "HBH 2008", before: 35, after: null, via: "ask" }],
      ["settings.room_capacity", { room: "HBH 1006", before: null, after: 40, via: "ask" }],
      ["settings.room_capacity", { room: "HBH 1006", before: 40, after: null, via: "ask" }],
    ],
  );
  assert.deepEqual(auditRows().map((x) => [x.meta.room, x.meta.before, x.meta.after, x.meta.via]), [["HBH 2008", null, 35, "ask"], ["HBH 2008", 35, null, "ask"], ["HBH 1006", null, 40, "ask"], ["HBH 1006", 40, null, "ask"]]);
  assertChainOk(env);
});

test("only an admin with edit rights gets the card; an editor reads the room and the Rooms page's read-only line, and the route refuses the save too", async () => {
  world();
  const since = seqOf(env);
  const r = await post("set HBH 1006 to 40 seats", fx.ED);
  assert.equal(r.roomPlan, undefined);
  assert.equal(r.answer, `${READ_ONLY_ROOMS} HBH 1006: 38 seats (the files). Sections in it this term: 95-703 A (limit 38, max 50, 3 taken), 95-703 B (limit 38, max 50, 3 taken), 95-703 C (limit 38, max 50, 0 taken).`);
  assert.equal((await post("remove room HBH 1006", fx.ED)).answer, `${READ_ONLY_ROOMS} HBH 1006: 38 seats (the files). Sections in it this term: 95-703 A (limit 38, max 50, 3 taken), 95-703 B (limit 38, max 50, 3 taken), 95-703 C (limit 38, max 50, 0 taken).`);
  assert.equal((await post("add room HBH 2008 with 35 seats", fx.ED)).answer, READ_ONLY_ROOMS);
  // the reads work for every staff role
  assert.match((await post("what rooms do we have", fx.ED)).answer, /^3 rooms this term:\n/);
  assert.equal((await post("how many seats does HBH 1004 have", fx.ED)).answer, "HBH 1004: 60 seats (the files). No section of this term meets in it.");
  // the save itself is the Rooms page's gate: an editor is refused there as well, and nothing is written or logged
  const { roomPlan } = await post("set HBH 1006 to 40 seats");
  assert.equal((await applyPlan(roomPlan, fx.ED)).status, 403);
  assert.equal(seqOf(env), since);
  assert.equal(env.db.read("workspaces/ws1").roomCaps, undefined);
});

test("PR #131 review: a term with no files yet answers room questions from the workspace's rooms on file, as the Rooms page lists them", async () => {
  world();
  // Fall 2026 (t2) has no dataset; the workspace's rooms on file came with Fall 2027's upload
  env.seed("workspaces/ws1", { ...env.db.read("workspaces/ws1"), roomSheet: { rooms: [{ room: "HBH 1004", seats: 60 }, { room: "HBH 1006", seats: 38 }], filename: "Room_Capacity.xlsx", termId: "t1", termName: "Fall 2027", datasetId: "ds1", uploadedBy: fx.ERIN, uploadedAt: "2026-11-05T00:00:00.000Z" } });
  const askT2 = async (request) => {
    const r = await fx.call(ask, "POST", { email: fx.ERIN, body: { request, termId: "t2" } }, env);
    assert.equal(r.status, 200, `${request}: ${r.text}`);
    return r.json;
  };
  const seats = await askT2("how many seats does HBH 1004 have");
  assert.match(seats.answer, /HBH 1004/);
  assert.match(seats.answer, /60 seats/);
  assert.doesNotMatch(seats.answer, /don't see a room/);
  // PR #131 review (Bugbot): the no-op clear on a term with no files names the rooms on file, not "the files"
  const clear = await askT2("clear HBH 1004's capacity");
  assert.match(clear.answer, /HBH 1004 has no saved capacity; the rooms on file' 60 is in use\. Nothing to change\./);
  const list = await askT2("what rooms do we have");
  assert.match(list.answer, /HBH 1004/);
  assert.match(list.answer, /HBH 1006/);
  // a write on that term plans against the same rooms: the card names the seats on file
  const plan = await askT2("set HBH 1004 to 50 seats");
  assert.ok(plan.roomPlan, plan.answer);
  assert.equal(plan.roomPlan.rows[0].room, "HBH 1004");
  assert.equal(plan.roomPlan.rows[0].before, 60);
  // nothing on file at all: the old answer stands
  env.seed("workspaces/ws1", { ...env.db.read("workspaces/ws1"), roomSheet: null });
  const none = await askT2("how many seats does HBH 1004 have");
  assert.match(none.answer, /don't see a room called HBH 1004/);
});

/** The workspace's rooms on file as Fall 2027's upload left them: HBH 1004 (60, nothing in it) and HBH 1006 (38). */
const seedRoomsOnFile = () =>
  env.seed("workspaces/ws1", { ...env.db.read("workspaces/ws1"), roomSheet: { rooms: [{ room: "HBH 1004", seats: 60 }, { room: "HBH 1006", seats: 38 }], filename: "Room_Capacity.xlsx", termId: "t1", termName: "Fall 2027", datasetId: "ds1", uploadedBy: fx.ERIN, uploadedAt: "2026-11-05T00:00:00.000Z" } });
/** What the card's Apply sends for a row on file (AskRoomSheet.tsx RoomChangesCard.apply → api.removeRoom): the Rooms
 *  page's own Remove, the same body; the route marks nothing "via Ask" for it (api.removeRoom sends no `via`). */
const applyRemove = (termId, plan, email = fx.ERIN) => fx.call(rooms, "PATCH", { email, params: { termId }, body: { room: plan.rows[0].room, remove: true } }, env);

test("PR #131 review (Codex): 'remove room HBH 1004' on a term with no files yet is a card for a room on file that nothing uses, applied through the Rooms page's own Remove, never 'in this term's files'", async () => {
  world();
  seedRoomsOnFile();
  const askT2 = async (request, email = fx.ERIN) => {
    const r = await fx.call(ask, "POST", { email, body: { request, termId: "t2" } }, env);
    assert.equal(r.status, 200, `${request}: ${r.text}`);
    return r.json;
  };
  const since = seqOf(env);
  // Fall 2026 (t2) has no dataset: HBH 1004 is a room on file, in no section, so the Rooms page offers Remove; Ask too
  const r = await askT2("remove room HBH 1004");
  assert.ok(r.roomPlan, `a card, not a refusal: ${r.answer}`);
  assert.doesNotMatch(r.answer, /this term's files/);
  assert.equal(r.roomPlan.kind, "remove");
  assert.deepEqual(r.roomPlan.rows.map((x) => [x.key, x.room, x.before, x.after, x.action, x.expect, x.onFile]), [["HBH1004", "HBH 1004", 60, null, null, null, true]]);
  assert.equal(r.answer, "Takes HBH 1004 (60 seats on file) off the rooms on file for every later term. Nothing changes until you press Apply.");
  assert.equal(R.savedLine(r.roomPlan.rows[0]), "Removed HBH 1004 from the rooms on file; every later term starts without it. To bring it back, say: add room HBH 1004 with 60 seats.");
  assert.equal(seqOf(env), since, "a card writes nothing");
  // the reads say where a new term's rooms come from
  assert.equal((await askT2("how many seats does HBH 1004 have")).answer, "HBH 1004: 60 seats (the rooms on file). No section of this term meets in it.");

  // Apply: the Rooms page's own Remove (rooms-store.removeRoom), with its chain entry and audit row
  const removed = await applyRemove("t2", r.roomPlan);
  assert.equal(removed.status, 200, removed.text);
  assert.deepEqual(removed.json.roomSheet.rooms, [{ room: "HBH 1006", seats: 38 }]);
  assert.deepEqual(removed.json.roomCaps, []);
  assert.deepEqual(chain(env).filter((e) => e.seq > since).map((e) => [e.type, e.target, e.details]), [
    ["settings.room_removed", { workspaceId: "ws1", termId: "t2" }, { room: "HBH 1004", onFile: 60, saved: null }],
  ]);
  const row = env.db.list("terms/t2/audit").find((a) => a.action === "room_removed");
  assert.deepEqual([row.actor, row.meta], [fx.ERIN, { room: "HBH 1004", onFile: 60, saved: null, scope: "workspace", workspaceId: "ws1" }]);
  assertChainOk(env);
  assert.equal((await askT2("how many seats does HBH 1004 have")).answer, R.roomNotFound("HBH 1004"));
  assert.match((await askT2("what rooms do we have")).answer, /^1 room this term:\nHBH 1006: 38 seats · no section this term$/);

  // a room on file with a saved capacity: the capacity goes with it, said so
  assert.equal((await fx.call(rooms, "PATCH", { email: fx.ERIN, params: { termId: "t2" }, body: { room: "HBH 1006", seats: 40 } }, env)).status, 200);
  const saved = await askT2("remove room HBH 1006");
  assert.equal(saved.answer, "Takes HBH 1006 (38 seats on file, saved capacity 40) off the rooms on file for every later term; its saved capacity goes with it. Nothing changes until you press Apply.");
  assert.deepEqual(saved.roomPlan.rows.map((x) => [x.before, x.after, x.expect, x.onFile]), [[40, null, 40, true]]);
  // the last room off the file: the record goes to null, as the Rooms page's Remove leaves it
  assert.equal((await applyRemove("t2", saved.roomPlan)).json.roomSheet, null);
  assert.deepEqual((await getRooms()).json.roomCaps, [], "the saved capacity went with it");

  // an editor reads the room and the Rooms page's read-only line; the Remove itself is refused at the route
  seedRoomsOnFile();
  assert.equal((await askT2("remove room HBH 1004", fx.ED)).answer, `${READ_ONLY_ROOMS} HBH 1004: 60 seats (the rooms on file). No section of this term meets in it.`);
  assert.equal((await applyRemove("t2", { rows: [{ room: "HBH 1004" }] }, fx.ED)).status, 403);

  // on Fall 2027 (t1), whose files name both rooms: the Rooms page offers Remove for HBH 1004 (on file, nothing in it;
  // this term's files keep it until their next upload) and says to move 95-703 out of HBH 1006 first; Ask says the same
  const t1Plan = await post("remove room HBH 1004");
  assert.ok(t1Plan.roomPlan, t1Plan.answer);
  assert.equal(t1Plan.answer, "Takes HBH 1004 (60 seats on file) off the rooms on file for every later term; this term's files keep it until their next upload. Nothing changes until you press Apply.");
  assert.equal((await post("remove room HBH 1006")).answer, R.roomInUse("HBH 1006", ["95-703 A", "95-703 B", "95-703 C"]));
  // a room only this term's files name (HBH 1004 once it is off the rooms on file; nothing in it) keeps the refusal
  env.seed("workspaces/ws1", { ...env.db.read("workspaces/ws1"), roomSheet: { ...env.db.read("workspaces/ws1").roomSheet, rooms: [{ room: "HBH 1006", seats: 38 }] } });
  assert.equal((await post("remove room HBH 1004")).answer, "HBH 1004 is in this term's files, so it can't be removed: a re-upload would bring it straight back.");
});

test("the room forms never reach the student parsers, the data answers or the model; a bad count is the Rooms page's own 400 words, nothing written", async () => {
  world();
  const since = seqOf(env);
  for (const [q, answer] of [
    ["set HBH 1006 to 0 seats", "Enter a whole number of seats from 1 to 2000, or clear it to use the room sheet."],
    ["set HBH 1006 to 2500 seats", "Enter a whole number of seats from 1 to 2000, or clear it to use the room sheet."],
    ["set HBH 1006 to 38 seats", "HBH 1006 already has 38 seats (the files). Nothing to change."],
    ["remove room HBH 9999", R.roomNotFound("HBH 9999")],
    ["how many seats does HBH 9999 have", R.roomNotFound("HBH 9999")],
  ]) {
    const r = await post(q);
    assert.deepEqual([r.answer, r.plan, r.roomPlan, r.source], [answer, null, undefined, q.startsWith("how many") ? "rules" : "app"], q);
  }
  assert.equal(seqOf(env), since);
  // the student forms still work beside them (one typed move, read by the strict parser)
  const move = await post("move x00000003 95-703 to C");
  assert.ok(move.plan, move.answer);
  assert.equal(move.roomPlan, undefined);
});
