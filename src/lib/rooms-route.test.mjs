// node --test src/lib/rooms-route.test.mjs — round 9: room capacities edited in the app, through the REAL route on the
// in-memory Firestore. Stored once per workspace; admins and above change them; every change is one settings.room_capacity
// chain entry (room, before, after); the same number again writes nothing; a bad number is a plain 400. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { chain, seqOf, assertChainOk } = await import("./chain-test.mjs");
const { ROOM_SEATS_ERROR, ROOM_CAPS_MAX } = await import("./rooms.ts");
const { roomCapsOf } = await import("./rooms-store.ts");

const rooms = await import(new URL("../app/api/terms/[termId]/rooms/route.ts", import.meta.url).href);
const t1 = { termId: "t1" };

function world() {
  const env = installTestFirestore();
  fx.seedWorld(env);
  for (const e of [fx.ERIN, fx.ED, fx.SUPER]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
  return env;
}
const patch = (env, email, body) => fx.call(rooms, "PATCH", { email, params: t1, body }, env);
const get = (env, email) => fx.call(rooms, "GET", { email, params: t1 }, env);

test("an admin saves, keeps and clears a room's capacity; each change is one chain entry", async () => {
  const env = world();
  const first = (await get(env, fx.ED)).json;
  assert.deepEqual(
    { ...first, decisionsKey: typeof first.decisionsKey, roomsKey: typeof first.roomsKey },
    { roomCaps: [], roomSheet: null, termSheet: null, sectionMax: {}, sectionRoom: {}, roomDecisions: {}, decisionsKey: "string", roomsKey: "string" },
    "round 10 (K4): with the term's section maxes; round 11: and its section rooms; 2026-11-05: and the rooms on file (none yet); PR 4b-1: and the room decisions with the keys a room check is stamped with",
  );
  const since = seqOf(env);
  const saved = await patch(env, fx.ERIN, { room: " HBH 1006 ", seats: 30 });
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual(saved.json.roomCaps.map((c) => [c.key, c.room, c.seats, c.updatedBy]), [["HBH1006", "HBH 1006", 30, fx.ERIN]]);
  assert.equal(saved.json.roomSheet, null, "a capacity save carries the rooms on file (none yet), so a tab told of the save has the sheet");
  assert.equal(env.db.read("workspaces/ws1").roomCaps.HBH1006.seats, 30, "stored on the workspace, by normalized room");
  const entries = chain(env).filter((e) => e.seq > since);
  assert.deepEqual(entries.map((e) => [e.type, e.target, e.details]), [
    ["settings.room_capacity", { workspaceId: "ws1", termId: "t1" }, { room: "HBH 1006", before: null, after: 30 }],
  ]);

  // the same number again (another spelling of the room): nothing written, nothing logged
  const writes = env.db.writes;
  assert.equal((await patch(env, fx.ERIN, { room: "hbh-1006", seats: 30 })).status, 200);
  assert.equal(seqOf(env), since + 1);
  assert.equal(env.db.writes, writes);

  // an editor reads it (the next build uses it); clearing goes back to the room sheet
  assert.deepEqual((await get(env, fx.ED)).json.roomCaps.map((c) => c.seats), [30]);
  const cleared = await patch(env, fx.ERIN, { room: "HBH 1006", seats: null });
  assert.deepEqual(cleared.json, { roomCaps: [], roomSheet: null, sectionMax: {}, sectionRoom: {} });
  assert.deepEqual(chain(env).at(-1).details, { room: "HBH 1006", before: 30, after: null });
  assert.equal(seqOf(env), since + 2);
  assertChainOk(env);
});

test("only admins and above change a capacity; a bad number or room is a plain 400 and writes nothing", async () => {
  const env = world();
  const since = seqOf(env);
  assert.equal((await patch(env, fx.ED, { room: "HBH 1006", seats: 30 })).status, 403);
  for (const seats of [0, -1, 2.5, 2001, "30", undefined, true]) {
    const r = await patch(env, fx.ERIN, { room: "HBH 1006", seats });
    assert.equal(r.status, 400, String(seats));
    assert.equal(r.json.error, ROOM_SEATS_ERROR);
  }
  for (const room of ["", "   ", "--", "R".repeat(81), 12]) assert.equal((await patch(env, fx.ERIN, { room, seats: 30 })).status, 400, String(room));
  assert.equal(seqOf(env), since);
  assert.equal(env.db.read("workspaces/ws1").roomCaps, undefined);
});

test("a workspace keeps at most ROOM_CAPS_MAX edited rooms", async () => {
  const env = world();
  const full = Object.fromEntries(
    Array.from({ length: ROOM_CAPS_MAX }, (_, i) => [`HBH${i}`, { room: `HBH ${i}`, seats: 20, updatedBy: fx.ERIN, updatedAt: "2026-10-26T12:00:00.000Z" }]),
  );
  env.seed("workspaces/ws1", { ...env.db.read("workspaces/ws1"), roomCaps: full });
  const r = await patch(env, fx.ERIN, { room: "HBH 99999", seats: 30 });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /at most 1,000 edited rooms/);
  assert.equal((await patch(env, fx.ERIN, { room: "HBH 5", seats: 30 })).status, 200, "an edited room can still change");
});

test("roomCapsOf skips anything that isn't a saved capacity", () => {
  assert.deepEqual(roomCapsOf(null), []);
  assert.deepEqual(roomCapsOf([1]), []);
  assert.deepEqual(
    roomCapsOf({ B: { room: "HBH 2", seats: 0 }, A: { room: "HBH 10", seats: 12 }, C: "x", D: { room: "HBH 9", seats: 40, updatedBy: 3 } }).map((c) => [c.key, c.seats, c.updatedBy]),
    [["D", 40, ""], ["A", 12, ""]],
  );
});

// ---------- round 10 (K1): what already worked, pinned ----------
const R = {
  datasets: await import(new URL("../app/api/terms/[termId]/datasets/route.ts", import.meta.url).href),
  dataset: await import(new URL("../app/api/terms/[termId]/datasets/[datasetId]/route.ts", import.meta.url).href),
  terms: await import(new URL("../app/api/terms/route.ts", import.meta.url).href),
  term: await import(new URL("../app/api/terms/[termId]/route.ts", import.meta.url).href),
  choices: await import(new URL("../app/api/terms/[termId]/choices/route.ts", import.meta.url).href),
};
/** The fixture's files with 95-703's sections in HBH 1006 (sheet 38, max 40), as a round 9 convert gives them. */
function roomDataset() {
  const d = fx.dataset();
  d.sections = d.sections.map((s) => (s.course === "95-703" ? { ...s, room: s.section === "B" ? "hbh-1006" : "HBH 1006", roomCapacity: 38, maxEnrollment: 40, capacity: 38 } : s));
  return d;
}
/** The build's own step (build-choices.datasetWithChoices) on the real routes, as `email`. */
const buildDeps = (env, email = fx.ERIN) => {
  const ok = (r) => (r.status === 200 || r.status === 201 ? r.json : Promise.reject(new Error(`${r.status} ${r.text.slice(0, 200)}`)));
  return {
    getChoices: async (termId) => ok(await fx.call(R.choices, "GET", { email, params: { termId } }, env)),
    createDataset: async (termId, body) => ok(await fx.call(R.datasets, "POST", { email, params: { termId }, body }, env)),
    getRoomCaps: async (termId) => ok(await fx.call(rooms, "GET", { email, params: { termId } }, env)),
    getTerm: async (termId) => ok(await fx.call(R.term, "GET", { email, params: { termId } }, env)),
  };
};
const limitsOf = (ds) => Object.fromEntries(ds.sections.filter((s) => s.room).map((s) => [`${s.course} ${s.section}`, s.capacity]));

test("round 10 (K1): an edited capacity survives a re-upload, and the build after it uses it", async () => {
  const env = world();
  assert.equal((await patch(env, fx.ERIN, { room: "HBH 1006", seats: 30 })).status, 200);
  // a re-upload: the files again, the room on the sheet with its own 38
  const d = roomDataset();
  const up = await fx.call(R.datasets, "POST", { email: fx.ERIN, params: t1, body: { dataset: d, importReport: { errors: [], warnings: [] }, inputs: {} } }, env);
  assert.equal(up.status, 201, up.text);
  assert.equal(env.db.read("terms/t1").latestDatasetId, up.json.datasetId);
  assert.deepEqual((await get(env, fx.ED)).json.roomCaps.map((c) => [c.room, c.seats]), [["HBH 1006", 30]], "the upload left it alone");
  const { datasetWithChoices } = await import("./build-choices.ts");
  const built = await datasetWithChoices("t1", d, up.json.datasetId, buildDeps(env));
  assert.notEqual(built.datasetId, up.json.datasetId, "a derived dataset for the build");
  assert.deepEqual(limitsOf(built.dataset), { "95-703 A": 30, "95-703 B": 30, "95-703 C": 30 }, "the smaller of the max (40) and the edited room (30)");
  assert.equal(env.db.read("terms/t1").latestDatasetId, up.json.datasetId, "the files stay the term's latest");
});

test("round 10 (K1): a new term of the same workspace uses the workspace's capacities; another workspace's term never does", async () => {
  const env = world();
  assert.equal((await patch(env, fx.ERIN, { room: "HBH 1006", seats: 30 })).status, 200);
  const created = await fx.call(R.terms, "POST", { email: fx.ERIN, body: { season: "Spring", year: 2028, dataMode: "real" } }, env);
  assert.equal(created.status, 201, created.text);
  const t3 = created.json.term.id;
  assert.equal(created.json.term.workspaceId, "ws1");
  const next = await fx.call(rooms, "GET", { email: fx.ED, params: { termId: t3 } }, env);
  assert.deepEqual(next.json.roomCaps.map((c) => [c.room, c.seats]), [["HBH 1006", 30]], "kept once per workspace: no copy needed");
  // its first build applies them too
  const d = roomDataset();
  const up = await fx.call(R.datasets, "POST", { email: fx.ERIN, params: { termId: t3 }, body: { dataset: d, importReport: { errors: [], warnings: [] }, inputs: {} } }, env);
  assert.equal(up.status, 201, up.text);
  const { datasetWithChoices } = await import("./build-choices.ts");
  assert.deepEqual(limitsOf((await datasetWithChoices(t3, d, up.json.datasetId, buildDeps(env))).dataset), { "95-703 A": 30, "95-703 B": 30, "95-703 C": 30 });
  // a term of another workspace (ws2, Erin an admin there too) has its own capacities: none, whatever ws1 saved
  // (documented: they don't move with a term into another workspace)
  env.seed("workspaces/ws2", { name: "second workspace", ownerEmail: fx.SUPER, createdAt: fx.past(50), createdBy: fx.SUPER });
  env.seed(`workspaces/ws2/members/${fx.ERIN}`, { role: "admin", invitedBy: fx.SUPER, createdAt: fx.past(5) });
  const other = await fx.call(rooms, "GET", { email: fx.ERIN, params: { termId: "tother" } }, env);
  assert.equal(other.status, 200, other.text);
  assert.deepEqual(other.json.roomCaps, []);
});

// ---------- round 10 (K4): a section's max, per term ----------
const { SECTION_MAX_ERROR, SECTION_MAXES_MAX } = await import("./rooms.ts");
const { sectionMaxOf } = await import("./rooms-store.ts");
const setMax = (env, email, body, termId = "t1") => fx.call(rooms, "PATCH", { email, params: { termId }, body }, env);
const auditRows = (env, termId = "t1") => env.db.list(`terms/${termId}/audit`);

test("round 10 (K4): an admin sets, keeps and clears a section's max; one chain entry and one History row each, nothing for the same again", async () => {
  const env = world();
  const since = seqOf(env);
  const r = await setMax(env, fx.ERIN, { section: " 95-703 A ", max: 2 });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(Object.keys(r.json.sectionMax), ["95-703 A"]);
  assert.equal(r.json.sectionMax["95-703 A"].max, 2);
  assert.equal(r.json.sectionMax["95-703 A"].updatedBy, fx.ERIN);
  assert.deepEqual(r.json.roomCaps, [], "the rooms come with it");
  assert.equal(env.db.read("terms/t1").sectionMax["95-703 A"].max, 2, "stored on the term, by section key");
  assert.deepEqual(chain(env).filter((e) => e.seq > since).map((e) => [e.type, e.target, e.details]), [
    ["settings.section_max", { workspaceId: "ws1", termId: "t1" }, { section: "95-703 A", before: null, after: 2 }],
  ]);
  const rows = auditRows(env).filter((x) => x.action === "section_max_changed");
  assert.deepEqual(rows.map((x) => [x.actor, x.course, x.meta]), [[fx.ERIN, "95-703", { section: "95-703 A", before: null, after: 2 }]]);
  // the same number again: nothing written, nothing logged
  const writes = env.db.writes;
  assert.equal((await setMax(env, fx.ERIN, { section: "95-703 A", max: 2 })).status, 200);
  assert.equal(env.db.writes, writes);
  assert.equal(seqOf(env), since + 1);
  // GET (any staff member who reads the term) has it; clearing goes back to the uploaded max
  assert.equal((await get(env, fx.ED)).json.sectionMax["95-703 A"].max, 2);
  const cleared = await setMax(env, fx.ERIN, { section: "95-703 A", max: null });
  assert.deepEqual(cleared.json.sectionMax, {});
  assert.deepEqual(chain(env).at(-1).details, { section: "95-703 A", before: 2, after: null });
  assert.equal(auditRows(env).filter((x) => x.action === "section_max_changed").length, 2);
  assert.equal((await setMax(env, fx.ERIN, { section: "95-703 A", max: null })).status, 200, "clearing one not set");
  assert.equal(seqOf(env), since + 2);
  assertChainOk(env);
});

test("round 10 (K4): only admins, only an open term; a bad section or max is a plain 400 and writes nothing", async () => {
  const env = world();
  const since = seqOf(env);
  assert.equal((await setMax(env, fx.ED, { section: "95-703 A", max: 2 })).status, 403);
  for (const max of [0, -1, 2.5, 2001, "2", undefined, true]) {
    const r = await setMax(env, fx.ERIN, { section: "95-703 A", max });
    assert.equal(r.status, 400, String(max));
    assert.equal(r.json.error, SECTION_MAX_ERROR);
  }
  for (const section of ["", "A", "95-703", "__x y", "95-703\u0000A", "9".repeat(30) + " " + "A".repeat(30), 12, null]) {
    const r = await setMax(env, fx.ERIN, { section, max: 2 });
    assert.equal(r.status, 400, JSON.stringify(section));
    assert.match(r.json.error, /Name the section as the files do/);
  }
  // a final term (its files are being sent) and an archived one: 409, before or inside the transaction
  const final = await setMax(env, fx.ERIN, { section: "95-703 A", max: 2 }, "tpast");
  assert.equal(final.status, 409, final.text);
  env.seed("terms/t2", { ...env.db.read("terms/t2"), status: "archived" });
  assert.equal((await setMax(env, fx.ERIN, { section: "95-703 A", max: 2 }, "t2")).status, 409);
  assert.equal(seqOf(env), since);
  assert.equal(env.db.read("terms/t1").sectionMax, undefined);
  // a term keeps at most SECTION_MAXES_MAX of them; one already set can still change
  const full = Object.fromEntries(Array.from({ length: SECTION_MAXES_MAX }, (_, i) => [`95-${String(i).padStart(3, "0")} A`, { max: 5, updatedBy: fx.ERIN, updatedAt: "2026-10-27T12:00:00.000Z" }]));
  env.seed("terms/t1", { ...env.db.read("terms/t1"), sectionMax: full });
  const over = await setMax(env, fx.ERIN, { section: "90-801 A1", max: 2 });
  assert.equal(over.status, 400);
  assert.match(over.json.error, /at most 1,000 section maxes/);
  assert.equal((await setMax(env, fx.ERIN, { section: "95-005 A", max: 6 })).status, 200);
});

test("round 10 (K4): a section's max survives a re-upload, and the next build's limit is the smaller of it and the room", async () => {
  const env = world();
  assert.equal((await setMax(env, fx.ERIN, { section: "95-703 A", max: 20 })).status, 200);
  assert.equal((await setMax(env, fx.ERIN, { section: "95-703 B", max: 50 })).status, 200);
  assert.equal((await patch(env, fx.ERIN, { room: "HBH 1006", seats: 30 })).status, 200);
  const d = roomDataset();
  const up = await fx.call(R.datasets, "POST", { email: fx.ERIN, params: t1, body: { dataset: d, importReport: { errors: [], warnings: [] }, inputs: {} } }, env);
  assert.equal(up.status, 201, up.text);
  assert.deepEqual(Object.keys(sectionMaxOf(env.db.read("terms/t1").sectionMax)).sort(), ["95-703 A", "95-703 B"], "the upload left them alone");
  const { datasetWithChoices } = await import("./build-choices.ts");
  const built = await datasetWithChoices("t1", d, up.json.datasetId, buildDeps(env));
  // A: its max 20 under the room's 30; B: the room's 30 under its max 50; C: the typed 40 and the room's 30
  assert.deepEqual(limitsOf(built.dataset), { "95-703 A": 20, "95-703 B": 30, "95-703 C": 30 });
  assert.equal(built.dataset.sections.find((s) => s.section === "A").maxEnrollment, 20);
});

test("round 10 (K4): a section's max changed in a copied term is no longer marked copied", async () => {
  const env = world();
  env.seed("terms/t1", { ...env.db.read("terms/t1"), copiedFrom: { termId: "t2", name: "Fall 2026", fields: ["unitTargets", "sectionMax"] } });
  assert.equal((await setMax(env, fx.ERIN, { section: "95-703 A", max: 2 })).status, 200);
  assert.deepEqual(env.db.read("terms/t1").copiedFrom, { termId: "t2", name: "Fall 2026", fields: ["unitTargets"] });
});

test("sectionMaxOf skips anything that isn't a saved max", () => {
  assert.deepEqual(sectionMaxOf(null), {});
  assert.deepEqual(sectionMaxOf([1]), {});
  assert.deepEqual(sectionMaxOf({ "95-703 A": { max: 0 }, "95-703 B": { max: 12, updatedBy: 3 }, "95-703 C": "x" }), { "95-703 B": { max: 12, updatedBy: "", updatedAt: "" } });
});

// ---------- round 10 (K5): a room's capacity change is in History too ----------
test("round 10 (K5): a capacity change writes a room_capacity_changed row on the term it was changed from, marked workspace-wide; the same again writes none", async () => {
  const env = world();
  assert.equal((await patch(env, fx.ERIN, { room: "HBH 1006", seats: 30 })).status, 200);
  assert.equal((await patch(env, fx.ERIN, { room: "hbh-1006", seats: 30 })).status, 200, "the same number");
  assert.equal((await patch(env, fx.ERIN, { room: "HBH 1006", seats: null })).status, 200);
  const rows = auditRows(env).filter((x) => x.action === "room_capacity_changed");
  assert.deepEqual(rows.map((x) => [x.actor, x.meta]).sort((a, b) => String(a[1].after).localeCompare(String(b[1].after))), [
    [fx.ERIN, { room: "HBH 1006", before: null, after: 30, scope: "workspace", workspaceId: "ws1" }],
    [fx.ERIN, { room: "HBH 1006", before: 30, after: null, scope: "workspace", workspaceId: "ws1" }],
  ]);
  assert.deepEqual(auditRows(env, "t2").filter((x) => x.action === "room_capacity_changed"), [], "only the term it was changed from");
  // a refused change writes no row either
  assert.equal((await patch(env, fx.ERIN, { room: "HBH 1006", seats: 0 })).status, 400);
  assert.equal(auditRows(env).filter((x) => x.action === "room_capacity_changed").length, 2);
});

// ---------- round 11: a section moved to another room, per term ----------
const { SECTION_ROOM_ERROR, SECTION_ROOMS_MAX } = await import("./rooms.ts");
const { sectionRoomOf } = await import("./rooms-store.ts");

test("round 11: an admin moves, keeps and clears a section's room; one chain entry and one History row each, nothing for the same again", async () => {
  const env = world();
  const since = seqOf(env);
  const r = await setMax(env, fx.ERIN, { section: " 95-703 A ", room: " HBH 2003 " });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(Object.keys(r.json.sectionRoom), ["95-703 A"]);
  assert.equal(r.json.sectionRoom["95-703 A"].room, "HBH 2003", "trimmed, else as sent (the page sends the files' spelling)");
  assert.equal(r.json.sectionRoom["95-703 A"].updatedBy, fx.ERIN);
  assert.deepEqual([r.json.roomCaps, r.json.sectionMax], [[], {}], "the rooms and the maxes come with it");
  assert.equal(env.db.read("terms/t1").sectionRoom["95-703 A"].room, "HBH 2003", "stored on the term, by section key");
  assert.deepEqual(chain(env).filter((e) => e.seq > since).map((e) => [e.type, e.target, e.details]), [
    ["settings.section_room", { workspaceId: "ws1", termId: "t1" }, { section: "95-703 A", before: null, after: "HBH 2003" }],
  ]);
  const rows = auditRows(env).filter((x) => x.action === "section_room_changed");
  assert.deepEqual(rows.map((x) => [x.actor, x.course, x.meta]), [[fx.ERIN, "95-703", { section: "95-703 A", before: null, after: "HBH 2003" }]]);
  // the same room again: nothing written, nothing logged
  const writes = env.db.writes;
  assert.equal((await setMax(env, fx.ERIN, { section: "95-703 A", room: "HBH 2003" })).status, 200);
  assert.equal(env.db.writes, writes);
  assert.equal(seqOf(env), since + 1);
  // GET (any staff member who reads the term) has it; a max on the same key leaves the room alone, and the other way round
  assert.equal((await get(env, fx.ED)).json.sectionRoom["95-703 A"].room, "HBH 2003");
  const withMax = await setMax(env, fx.ERIN, { section: "95-703 A", max: 20 });
  assert.deepEqual([withMax.json.sectionMax["95-703 A"].max, withMax.json.sectionRoom["95-703 A"].room], [20, "HBH 2003"]);
  const moved = await setMax(env, fx.ERIN, { section: "95-703 A", room: "HBH 1006" });
  assert.deepEqual([moved.json.sectionMax["95-703 A"].max, moved.json.sectionRoom["95-703 A"].room], [20, "HBH 1006"]);
  assert.deepEqual(chain(env).at(-1).details, { section: "95-703 A", before: "HBH 2003", after: "HBH 1006" });
  // clearing goes back to the uploaded room
  const cleared = await setMax(env, fx.ERIN, { section: "95-703 A", room: null });
  assert.deepEqual(cleared.json.sectionRoom, {});
  assert.equal(cleared.json.sectionMax["95-703 A"].max, 20, "the max stays");
  assert.deepEqual(chain(env).at(-1).details, { section: "95-703 A", before: "HBH 1006", after: null });
  assert.equal(auditRows(env).filter((x) => x.action === "section_room_changed").length, 3);
  assert.equal((await setMax(env, fx.ERIN, { section: "95-703 A", room: null })).status, 200, "clearing one not set");
  assert.equal(seqOf(env), since + 4);
  assertChainOk(env);
});

test("round 11: only admins, only an open term; a bad section or room is a plain 400 with the page's words and writes nothing", async () => {
  const env = world();
  const since = seqOf(env);
  assert.equal((await setMax(env, fx.ED, { section: "95-703 A", room: "HBH 2003" })).status, 403);
  for (const room of ["", "   ", "--", "R".repeat(81), 12, true]) {
    const r = await setMax(env, fx.ERIN, { section: "95-703 A", room });
    assert.equal(r.status, 400, JSON.stringify(room));
    assert.equal(r.json.error, SECTION_ROOM_ERROR);
  }
  for (const section of ["", "A", "__x y", 12]) {
    const r = await setMax(env, fx.ERIN, { section, room: "HBH 2003" });
    assert.equal(r.status, 400, JSON.stringify(section));
    assert.match(r.json.error, /Name the section as the files do/);
  }
  assert.equal((await setMax(env, fx.ERIN, { section: "95-703 A", room: "HBH 2003" }, "tpast")).status, 409, "a final term");
  // a max and a room in one body: refused, never a max silently dropped
  const both = await setMax(env, fx.ERIN, { section: "95-703 A", room: "HBH 2003", max: 30 });
  assert.equal(both.status, 400);
  assert.match(both.json.error, /max or its room, not both/);
  assert.equal(seqOf(env), since);
  assert.equal(env.db.read("terms/t1").sectionRoom, undefined);
  assert.equal(env.db.read("terms/t1").sectionMax, undefined);
  // a term keeps at most SECTION_ROOMS_MAX of them; one already set can still change
  const full = Object.fromEntries(Array.from({ length: SECTION_ROOMS_MAX }, (_, i) => [`95-${String(i).padStart(3, "0")} A`, { room: "HBH 1", updatedBy: fx.ERIN, updatedAt: "2026-10-29T12:00:00.000Z" }]));
  env.seed("terms/t1", { ...env.db.read("terms/t1"), sectionRoom: full });
  const over = await setMax(env, fx.ERIN, { section: "90-801 A1", room: "HBH 2003" });
  assert.equal(over.status, 400);
  assert.match(over.json.error, /at most 1,000 section rooms/);
  assert.equal((await setMax(env, fx.ERIN, { section: "95-005 A", room: "HBH 2003" })).status, 200);
  // a copied term stays marked copied: the room is never a copied field
  env.seed("terms/t2", { ...env.db.read("terms/t2"), copiedFrom: { termId: "t1", name: "Fall 2026", fields: ["unitTargets", "sectionMax"] } });
  assert.equal((await setMax(env, fx.ERIN, { section: "95-703 A", room: "HBH 2003" }, "t2")).status, 200);
  assert.deepEqual(env.db.read("terms/t2").copiedFrom.fields, ["unitTargets", "sectionMax"]);
});

test("round 11: a moved section survives a re-upload; the build applies the move first, then the max and the room's capacity", async () => {
  const env = world();
  assert.equal((await setMax(env, fx.ERIN, { section: "95-703 A", room: "HBH 2003" })).status, 200);
  assert.equal((await setMax(env, fx.ERIN, { section: "95-703 B", room: "WEH 5201" })).status, 200, "a room nobody knows");
  assert.equal((await setMax(env, fx.ERIN, { section: "95-703 A", max: 50 })).status, 200);
  assert.equal((await patch(env, fx.ERIN, { room: "HBH 1006", seats: 30 })).status, 200);
  const d = { ...roomDataset(), recordsMax: true, rooms: [{ room: "HBH 1006", seats: 38 }, { room: "HBH 2003", seats: 45 }] };
  const up = await fx.call(R.datasets, "POST", { email: fx.ERIN, params: t1, body: { dataset: d, importReport: { errors: [], warnings: [] }, inputs: {} } }, env);
  assert.equal(up.status, 201, up.text);
  assert.deepEqual(Object.keys(sectionRoomOf(env.db.read("terms/t1").sectionRoom)).sort(), ["95-703 A", "95-703 B"], "the upload left them alone");
  const { datasetWithChoices } = await import("./build-choices.ts");
  const built = await datasetWithChoices("t1", d, up.json.datasetId, buildDeps(env));
  const by = Object.fromEntries(built.dataset.sections.filter((s) => s.course === "95-703").map((s) => [s.section, [s.room, s.roomCapacity, s.capacity]]));
  // A: moved to HBH 2003 (the sheet's 45) under its max 50; B: moved to a room nobody knows, the typed 40 alone; C: stays, the edited room's 30
  assert.deepEqual(by, { A: ["HBH 2003", 45, 45], B: ["WEH 5201", undefined, 40], C: ["HBH 1006", 30, 30] });
  assert.ok(!("roomCapacity" in built.dataset.sections.find((s) => s.course === "95-703" && s.section === "B")), "deleted, never 0");
});

test("round 11: sectionRoomOf skips anything that isn't a saved room", () => {
  assert.deepEqual(sectionRoomOf(null), {});
  assert.deepEqual(sectionRoomOf([1]), {});
  assert.deepEqual(sectionRoomOf({ "95-703 A": { room: "--" }, "95-703 B": { room: "HBH 1", updatedBy: 3 }, "95-703 C": "x", "95-703 D": { room: 5 } }), { "95-703 B": { room: "HBH 1", updatedBy: "", updatedAt: "" } });
});

test("round 11: a dataset carries the room sheet's rows (Dataset.rooms), bounded; one without them keeps its id", async () => {
  const env = world();
  const post = (dataset) => fx.call(R.datasets, "POST", { email: fx.ERIN, params: t1, body: { dataset, importReport: { errors: [], warnings: [] }, inputs: {} } }, env);
  const plain = await post(roomDataset());
  assert.equal(plain.status, 201, plain.text);
  const empty = await post({ ...roomDataset(), rooms: [] });
  assert.equal(empty.json.datasetId, plain.json.datasetId, "an empty list is no list: the same dataset");
  const withRooms = await post({ ...roomDataset(), rooms: [{ room: " HBH 1006 ", seats: 38 }, { room: "HBH 2003", seats: 45 }] });
  assert.equal(withRooms.status, 201, withRooms.text);
  assert.notEqual(withRooms.json.datasetId, plain.json.datasetId, "the sheet is part of the dataset");
  const saved = await fx.call(R.dataset, "GET", { email: fx.ED, params: { termId: "t1", datasetId: withRooms.json.datasetId } }, env);
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual(saved.json.dataset.rooms, [{ room: "HBH 1006", seats: 38 }, { room: "HBH 2003", seats: 45 }], "trimmed, and read back");
  for (const bad of [
    [{ room: "HBH 1006", seats: 0 }],
    [{ room: "HBH 1006", seats: 2.5 }],
    [{ room: "HBH 1006", seats: 100_001 }],
    [{ room: "", seats: 38 }],
    [{ room: "R".repeat(81), seats: 38 }],
    [{ room: "HBH 1006" }],
    Array.from({ length: 2001 }, (_, i) => ({ room: `R ${i}`, seats: 10 })),
    "HBH 1006",
  ]) {
    assert.equal((await post({ ...roomDataset(), rooms: bad })).status, 400, JSON.stringify(bad).slice(0, 60));
  }
});

// ---------- 2026-10-30: Ask's Room capacity workbook saves many rooms in one PATCH ----------
const { ROOM_CAPS_BATCH_MAX } = await import("./request-schemas.ts");
/** Counts runTransaction calls on the in-memory Firestore. */
function countTx(env) {
  const run = env.db.runTransaction.bind(env.db);
  const seen = { n: 0 };
  env.db.runTransaction = (fn) => {
    seen.n += 1;
    return run(fn);
  };
  return seen;
}
const capsOf = (env) => Object.fromEntries(Object.values(env.db.read("workspaces/ws1").roomCaps ?? {}).map((c) => [c.room, c.seats]));

test("a batch of rooms: one transaction, one chain call for all, History rows marked via Ask; an expect mismatch is skipped and named", async () => {
  const env = world();
  assert.equal((await patch(env, fx.ERIN, { room: "HBH 2003", seats: 30 })).status, 200);
  assert.equal((await patch(env, fx.ERIN, { room: "HBH 3001", seats: 12 })).status, 200);
  const since = seqOf(env);
  const tx = countTx(env);
  const r = await patch(env, fx.ERIN, {
    via: "ask",
    rooms: [
      { room: "HBH 1006", seats: 25 }, // new
      { room: "hbh-2003", seats: null, expect: 30 }, // cleared: back to the files
      { room: "HBH 3001", seats: 40, expect: 20 }, // someone saved 12 since the preview: skipped
      { room: "GHC 4401", seats: 50, expect: null },
    ],
  });
  assert.equal(r.status, 200, r.text);
  assert.equal(tx.n, 1, "one transaction for the batch");
  assert.deepEqual(r.json.changed, [
    { room: "HBH 1006", before: null, after: 25 },
    { room: "HBH 2003", before: 30, after: null },
    { room: "GHC 4401", before: null, after: 50 },
  ]);
  assert.deepEqual(r.json.skipped, [{ room: "HBH 3001", now: 12 }]);
  assert.deepEqual(r.json.roomCaps.map((c) => [c.room, c.seats]), [["GHC 4401", 50], ["HBH 1006", 25], ["HBH 3001", 12]]);
  assert.deepEqual(capsOf(env), { "HBH 1006": 25, "HBH 3001": 12, "GHC 4401": 50 });
  assert.deepEqual(r.json.sectionMax, {}, "the term's maxes and rooms come with it, as for one room");
  assert.equal("roomSheet" in r.json, true, "a batch save carries the rooms on file too");
  const entries = chain(env).filter((e) => e.seq > since);
  assert.deepEqual(entries.map((e) => [e.type, e.details]), [
    ["settings.room_capacity", { room: "HBH 1006", before: null, after: 25, via: "ask" }],
    ["settings.room_capacity", { room: "HBH 2003", before: 30, after: null, via: "ask" }],
    ["settings.room_capacity", { room: "GHC 4401", before: null, after: 50, via: "ask" }],
  ]);
  const rows = auditRows(env).filter((x) => x.action === "room_capacity_changed" && x.meta.via === "ask");
  assert.equal(rows.length, 3);
  assertChainOk(env);

  // Ask's Undo: the befores, expecting the afters; a room changed since stays and is named
  assert.equal((await patch(env, fx.ERIN, { room: "GHC 4401", seats: 55 })).status, 200);
  const undo = await patch(env, fx.ERIN, { via: "ask", rooms: r.json.changed.map((c) => ({ room: c.room, seats: c.before, expect: c.after })) });
  assert.equal(undo.status, 200, undo.text);
  assert.deepEqual(undo.json.skipped, [{ room: "GHC 4401", now: 55 }]);
  assert.deepEqual(capsOf(env), { "HBH 2003": 30, "HBH 3001": 12, "GHC 4401": 55 });

  // the same numbers again: nothing written, nothing logged
  const writes = env.db.writes;
  const again = await patch(env, fx.ERIN, { rooms: [{ room: "HBH 2003", seats: 30 }] });
  assert.deepEqual([again.json.changed, again.json.skipped], [[], []]);
  assert.equal(env.db.writes, writes);
});

test("a batch: only admins with edit access, 1 to ROOM_CAPS_BATCH_MAX rooms, each checked; a refusal writes nothing", async () => {
  const env = world();
  env.seed("access/vera@school.edu", { role: "viewer", download: true, name: null, addedBy: fx.SUPER, addedAt: fx.past(5), updatedBy: fx.SUPER, updatedAt: fx.past(5) });
  env.seed("workspaces/ws1/members/vera@school.edu", { role: "editor", invitedBy: fx.ERIN, createdAt: fx.past(5) });
  env.seed("users/vera@school.edu", { personalWorkspaceId: null, workspaceIds: ["ws1"], createdAt: fx.past(5), updatedAt: fx.past(5) });
  forgetNoAccess("vera@school.edu");
  const since = seqOf(env);
  const one = [{ room: "HBH 1006", seats: 25 }];
  assert.equal((await patch(env, "vera@school.edu", { rooms: one })).status, 403, "a viewer");
  assert.equal((await patch(env, fx.ED, { rooms: one })).status, 403, "an editor");
  const many = (n) => Array.from({ length: n }, (_, i) => ({ room: `HBH ${i + 1}`, seats: 20 }));
  for (const rooms of [[], many(ROOM_CAPS_BATCH_MAX + 1), "HBH 1006", [null]]) {
    const r = await patch(env, fx.ERIN, { rooms });
    assert.equal(r.status, 400, JSON.stringify(rooms).slice(0, 40));
    assert.match(r.json.error, /Send 1 to 200 rooms/);
  }
  // one bad room refuses the whole batch with the single room's words
  const bad = await patch(env, fx.ERIN, { rooms: [...one, { room: "HBH 2003", seats: 0 }] });
  assert.deepEqual([bad.status, bad.json.error], [400, ROOM_SEATS_ERROR]);
  assert.equal((await patch(env, fx.ERIN, { rooms: [...one, { room: "hbh-1006", seats: 9 }] })).status, 400, "a room twice");
  assert.equal((await patch(env, fx.ERIN, { rooms: [{ ...one[0], expect: 0 }] })).status, 400, "a bad expect");
  assert.equal((await patch(env, fx.ERIN, { rooms: one, room: "HBH 1006", seats: 25 })).status, 400, "a list and a room");
  assert.equal(seqOf(env), since);
  assert.equal(env.db.read("workspaces/ws1").roomCaps, undefined);
});

test("a batch of ROOM_CAPS_BATCH_MAX rooms saves in one transaction under Firestore's 500 writes", async () => {
  const env = world();
  const since = seqOf(env);
  const writes = env.db.writes;
  const tx = countTx(env);
  const rooms = Array.from({ length: ROOM_CAPS_BATCH_MAX }, (_, i) => ({ room: `HBH ${i + 1}`, seats: 20 + (i % 50) }));
  const r = await patch(env, fx.ERIN, { via: "ask", rooms });
  assert.equal(r.status, 200, r.text);
  assert.equal(tx.n, 1);
  assert.equal(r.json.changed.length, ROOM_CAPS_BATCH_MAX);
  assert.equal(Object.keys(env.db.read("workspaces/ws1").roomCaps).length, ROOM_CAPS_BATCH_MAX);
  assert.equal(seqOf(env), since + ROOM_CAPS_BATCH_MAX);
  // PR 4a.1: plus one term_live bump per live term of the workspace (three here), still far under 500
  assert.ok(env.db.writes - writes <= 2 * ROOM_CAPS_BATCH_MAX + 2 + 3, `${env.db.writes - writes} writes`);
  assertChainOk(env);
});
