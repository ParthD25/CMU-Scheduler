// node --test src/lib/build-keeps-placements.test.mjs — 2026-11-20 (the owner's decisions after the 2026-11-17 meeting;
// build plan 8.2: the system shows an overage and must not silently remove the office's existing placements merely to
// make the numbers fit; past a room's seats a build keeps ONLY the Master sheet's own placements and rows a person saved
// with the room confirmed, room-keep.ts). ONE case through both languages, so the engine (scheduler/engine.py, step 7)
// and the server's build gate (store.ts createRun) can only change together:
//   a tiny term whose Master sheet puts FOUR students in 95-703 A, which meets alone in HBH 1002 (3 seats).
//   Python's `schedule` op keeps all four locked where they are, takes nobody out, adds nobody to the room and names
//   it with its amount. The server saves exactly that answer, records what was kept (`overRoomKept`, never
//   `overRoomConfirmed`: nobody was asked), the room is counted as OVER ROOM wherever the rows are read, and Mark as
//   final asks about it by its label and numbers. The same answer with ONE more row in the room is refused by the
//   server, and Python's independent check flags it. The same four as hand locks with no room confirm: the engine moves
//   one to another section, locked, and the server saves that with lock origin "fire"; the four kept are refused. Saved
//   by a person with the room confirmed (roomConfirmedAt), the next build keeps them and the server accepts it.
// The real op (webapi.dispatch) and the real routes on the in-memory Firestore (test-firestore.mjs; never a live
// database). Synthetic ids only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { camelKeys, snakeKeys } = await import("./wire-keys.ts");
const { overMaxEvents, overMaxFigure, roomAcceptKey } = await import("./over-max.ts");
const { overRoomMessage } = await import("./validator.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const runsRoute = await route("terms/[termId]/runs");
const runRoute = await route("terms/[termId]/runs/[runId]");
const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));
const ungz = (b) => JSON.parse(gunzipSync(b).toString());

const python = existsSync(".venv/bin/python") ? ".venv/bin/python" : existsSync(".venv/Scripts/python.exe") ? ".venv/Scripts/python.exe" : "python";
const py = (code, input) => {
  const out = spawnSync(python, ["-c", code], { input: JSON.stringify(input), encoding: "utf8", env: { ...process.env, PYTHONUTF8: "1" }, maxBuffer: 1 << 26 });
  assert.equal(out.status, 0, out.stderr);
  return JSON.parse(out.stdout);
};
const OP = "import json, sys\nfrom scheduler.webapi import dispatch\nprint(json.dumps(dispatch(json.load(sys.stdin))))";
// the op's own independent room check, on a base and a result given as rows
const CHECK = [
  "import json, sys",
  "from scheduler.room_keep import protected_pairs",
  "from scheduler.webapi import dataset_from_json, rooms_the_build_grew, schedule_from_json",
  "b = json.load(sys.stdin)",
  "ds = dataset_from_json(b['dataset'])",
  "base, _ = schedule_from_json(b['base'], [], ds)",
  "sch, _ = schedule_from_json(b['result'], [], ds)",
  "keep = protected_pairs(base, b.get('master_seed', []), b.get('room_confirmed', []))",
  "print(json.dumps(rooms_the_build_grew(ds, sch, base, set(), keep)))",
].join("\n");

const FOUR = ["x00000001", "x00000002", "x00000101", "x00000003"]; // the Master sheet's letters: all four in 95-703 A
const SEED = FOUR.map((a) => [a, "95-703", "95-703 A"]);
const LABEL = "HBH 1002 · 95-703 A";
const KEY43 = `${LABEL} 4/3`;

/** The fixture term with 95-703 A alone in HBH 1002 (3 seats, max 3) and every section's max on file. */
function dataset() {
  const ds = fx.dataset();
  const a = ds.sections.find((s) => s.course === "95-703" && s.section === "A");
  Object.assign(a, { capacity: 3, maxEnrollment: 3, room: "HBH 1002", roomCapacity: 3 });
  ds.recordsMax = true;
  ds.exemptions = { x00000004: ["93-801"] }; // an exemptions file was read, so the run is not a practice run
  return ds;
}

let env;
/** A term with no build yet, whose stored dataset carries the Master seed. */
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed("terms/t1", { ...env.db.read("terms/t1"), headRunId: null });
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(dataset()), seed: gz(SEED) });
  for (const e of [fx.ERIN, fx.ED, fx.SUPER]) forgetNoAccess(e);
}
const chainOf = (type) => env.db.list("audit_chain").map((d) => d.data ?? d).filter((e) => e.type === type).map((e) => e.details);
const auditOf = (action) => env.db.list("terms/t1/audit").filter((e) => e.action === action).map((e) => e.meta);

/** The first build as the Build page runs it: the Master letters as locked rows, then the engine, told which rows are
 *  the Master sheet's own (`masterSeed`, the dataset's stored seed) and which were saved with a room confirm. */
function build({ masterSeed = SEED, roomConfirmed = [], assignments = SEED.map((r) => [...r, true]) } = {}) {
  const ds = dataset();
  const answer = py(OP, snakeKeys({ op: "schedule", dataset: ds, settings: {}, locks: "keep", assignments, unplaced: [], masterSeed, roomConfirmed }));
  return { ds, answer, result: camelKeys(answer) };
}
/** What the Build page saves for an engine answer (build-schedule.ts saveBuilt; build-choices.ts roomData). */
const save = (result, assignments = result.assignments) =>
  fx.call(runsRoute, "POST", {
    email: fx.ERIN,
    params: { termId: "t1" },
    body: {
      kind: "engine", datasetId: "ds1", settings: result.settings, programs: [], baseRunId: null, source: null,
      assignments, unplaced: result.unplaced, summary: result.summary, timingMs: result.timingMs, warnings: result.warnings,
      seededFromMaster: { kept: assignments.filter((r) => r[3]).length, unknown: 0, notInDataset: 0 },
      ...(result.roomFlags.length ? { roomFlags: result.roomFlags } : {}),
      ...(result.fireLimit.length ? { fireLimit: result.fireLimit } : {}),
    },
  }, env);

test("the engine keeps the Master sheet's four in a 3-seat room and names it; the server saves that, records it, still counts it, and Mark final asks", async () => {
  const { ds, answer, result } = build();
  // ---- Python: all four kept locked, nobody taken out, nobody added, the room named with its amount
  const inA = answer.assignments.filter((r) => r[2] === "95-703 A");
  assert.deepEqual(inA.map((r) => [r[0], r[3]]).sort(), FOUR.map((a) => [a, true]).sort(), "the four, locked, and nobody else");
  assert.deepEqual([answer.fire_limit, answer.fire_outside, answer.kept_locked], [[], [], 4]);
  assert.deepEqual(answer.unplaced, [], "the two students who still need 95-703 go to another section, never the full room");
  const others = answer.assignments.filter((r) => r[1] === "95-703" && !FOUR.includes(r[0]));
  assert.deepEqual(others.map((r) => [r[0], r[3]]).sort(), [["x00000004", false], ["x00000102", false]]);
  assert.ok(others.every((r) => ["95-703 B", "95-703 C"].includes(r[2])), "in B or C, each within its own seats");
  assert.deepEqual(answer.room_flags.map((f) => [f.room, f.students, f.seats, f.with]), [["HBH 1002", 4, 3, [{ section: "95-703 A", students: 4 }]]]);
  const notes = answer.warnings.filter((w) => w.includes("OVER ROOM"));
  assert.deepEqual(notes, [
    "1 room holds more students than it has seats. They are the Master sheet's own placements, rows a person saved with the room confirmed, students outside this build's programs or students enrolled before, so the build left them where they are and added nobody to this room: HBH 1002, MW 9:00AM-10:20AM: 4 students in 3 seats, 1 over (95-703 A 4). It shows as OVER ROOM. Mark final will ask about it. To fix it, move a class to a larger room or move students to another section.",
  ]);
  assert.ok(!answer.warnings.some((w) => w.startsWith("Fire limit:") || w.includes("independent check")), "no fire limit, and the op's own checks pass");

  // ---- the server: one more row in the room than the engine kept is refused (unlocked, the build's own row)
  fresh();
  const grown = result.assignments.map((r) => (r[0] === "x00000004" && r[1] === "95-703" ? [r[0], r[1], "95-703 A", false] : r));
  const refused = await save(result, grown);
  assert.equal(refused.status, 400, refused.text);
  assert.deepEqual(refused.json, {
    error: "This build would put more students in a room than it has seats at the same moment: HBH 1002 · 95-703 A, 5 / 3 seats (4 before). The build never adds a student to a room that is at or past its seats. Build again.",
    code: "over_room",
  });
  assert.equal(refused.json.error, overRoomMessage([{ room: "HBH 1002", label: LABEL, members: ["95-703 A"], load: 5, before: 4, seats: 3 }], "build"));
  assert.equal(env.db.read("terms/t1").headRunId, null, "no run");
  // ... and Python's independent check says the same of those rows, and nothing of the engine's own answer
  const base = SEED.map((r) => [...r, true]);
  assert.deepEqual(py(CHECK, { dataset: snakeKeys(ds), base, result: grown, master_seed: SEED }), ["HBH 1002: 5 students in 3 seats (4 kept)"]);
  assert.deepEqual(py(CHECK, { dataset: snakeKeys(ds), base, result: result.assignments, master_seed: SEED }), []);

  // ---- the server saves the engine's own answer
  const saved = await save(result);
  assert.equal(saved.status, 201, saved.text);
  const runId = saved.json.run.id;
  const stored = ungz(env.db.read(`terms/t1/runs/${runId}/versions/${saved.json.version.id}`).assignments);
  assert.deepEqual(stored.filter((r) => r[2] === "95-703 A").map((r) => [r[0], r[3]]).sort(), FOUR.map((a) => [a, true]).sort());
  assert.deepEqual(ungz(env.db.read(`terms/t1/runs/${runId}`).masterLocks).sort(), [...SEED].sort(), "the four are the run's Master-sheet locks");
  assert.equal(saved.json.run.fireLimit, undefined);
  // recorded as kept with its numbers, in the chain and in the term's audit row; never as confirmed
  assert.deepEqual(chainOf("schedule.run_created").map((d) => [d.overRoomKept, d.overRoomConfirmed]), [[[KEY43], undefined]]);
  assert.deepEqual(auditOf("run_created").map((m) => [m.overRoomKept, m.overRoomConfirmed]), [[[KEY43], undefined]]);
  // still counted: the figure the Dashboard, Results' section report and Export read from the rows
  const rooms = overMaxEvents(ds.sections, stored, ds.recordsMax).filter((e) => e.kind === "room");
  assert.deepEqual(rooms.map((e) => [e.key, e.load, e.capacity, roomAcceptKey(e)]), [[LABEL, 4, 3, KEY43]]);
  assert.equal(overMaxFigure(ds.sections, stored, ds.recordsMax).over.filter((e) => e.kind === "room").length, 1, "the Dashboard reads 1 room");
  assert.deepEqual(saved.json.run.roomFlags.map((f) => [f.room, f.students, f.seats]), [["HBH 1002", 4, 3]]);

  // ---- Mark final asks about it, as it does for any room past its seats, and records the answer
  const markFinal = (extra = {}) => fx.call(runRoute, "PATCH", { email: fx.ERIN, params: { termId: "t1", runId }, body: { status: "final", baseVersionId: saved.json.version.id, ...extra } }, env);
  const asked = await markFinal();
  assert.equal(asked.status, 400, asked.text);
  assert.deepEqual(asked.json, {
    error: "HBH 1002 has 4 students at the same moment and it has 3 seats, 1 over (95-703 A). Mark final anyway? The files still say OVER ROOM.",
    code: "over_room",
    pushed: [KEY43],
  });
  assert.equal(env.db.read(`terms/t1/runs/${runId}`).status, "draft", "nothing written");
  const done = await markFinal({ confirmOverRoom: [KEY43] });
  assert.equal(done.status, 200, done.text);
  assert.equal(env.db.read(`terms/t1/runs/${runId}`).status, "final");
  assert.deepEqual(chainOf("schedule.finalized").map((d) => d.overRoomConfirmed), [[KEY43]]);
});

test("the same rows sent unlocked, or with the Master seed not naming one of them, are not the office's placements to the server", async () => {
  const { result } = build();
  // the stored seed names three of the four: the fourth locked row is something the page sent, and is refused
  fresh();
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), seed: gz(SEED.slice(0, 3)) });
  const forged = await save(result);
  assert.equal(forged.status, 400, forged.text);
  assert.deepEqual([forged.json.code, forged.json.pushed], ["over_room", undefined], "a refusal with no question to answer");
  assert.match(forged.json.error, /HBH 1002 · 95-703 A, 4 \/ 3 seats \(3 before\)/);
  // all four in the seed, one of them sent unlocked: an unlocked row is the build's to place, within the room
  fresh();
  const loose = await save(result, result.assignments.map((r) => (r[0] === "x00000003" && r[1] === "95-703" ? [r[0], r[1], r[2], false] : r)));
  assert.equal(loose.status, 400, loose.text);
  assert.match(loose.json.error, /HBH 1002 · 95-703 A, 4 \/ 3 seats \(3 before\)/);
  assert.equal(env.db.read("terms/t1").headRunId, null);
});

// ---- 2026-11-20, later (the owner): past a room only the Master sheet's own placements and rows saved with the room
// confirmed are kept. The same four as a person's hand locks, on a term whose dataset has no Master seed on file.
const versionsRoute = await route("terms/[termId]/runs/[runId]/versions");
/** The head version r1/v1 with `rows`, the dataset storing `seed` (none: no Master seed on file). */
function onHead(rows, seed = null) {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(dataset()), ...(seed ? { seed: gz(seed) } : {}) });
  env.seed("terms/t1/runs/r1/versions/v1", { ...env.db.read("terms/t1/runs/r1/versions/v1"), assignments: gz(rows), unplaced: gz([]) });
  for (const e of [fx.ERIN, fx.ED, fx.SUPER]) forgetNoAccess(e);
}
const HAND4 = fx.assignments().map((r) => (r[1] === "95-703" && FOUR.includes(r[0]) ? [r[0], r[1], "95-703 A", true] : r));
const headOf = (runId) => env.db.read(`terms/t1/runs/${runId}`).headVersionId;
const versionDoc = (runId, id = headOf(runId)) => env.db.read(`terms/t1/runs/${runId}/versions/${id}`);
/** A rebuild of every program from the head r1, as the Build page saves it. */
const rebuild = (result, assignments = result.assignments) =>
  fx.call(runsRoute, "POST", {
    email: fx.ERIN,
    params: { termId: "t1" },
    body: {
      kind: "engine", datasetId: "ds1", settings: result.settings, programs: [], baseRunId: "r1", source: null,
      assignments, unplaced: result.unplaced, summary: result.summary, timingMs: result.timingMs, warnings: result.warnings,
      ...(result.roomFlags.length ? { roomFlags: result.roomFlags } : {}),
      ...(result.fireLimit.length ? { fireLimit: result.fireLimit } : {}),
    },
  }, env);

test("the same four as hand locks with no room confirm: the engine moves one out, locked, and the server saves it as the fire limit's; all four kept is refused", async () => {
  const { ds, answer, result } = build({ masterSeed: [], assignments: HAND4 });
  // ---- Python: the room ends at its seats; one of the four is moved, locked, to another 95-703 section with space
  const inA = answer.assignments.filter((r) => r[2] === "95-703 A");
  assert.equal(inA.length, 3);
  assert.deepEqual(answer.room_flags, []);
  assert.equal(answer.fire_limit.length, 1);
  const [f] = answer.fire_limit;
  assert.equal(f.from, "95-703 A");
  assert.ok(["95-703 B", "95-703 C"].includes(f.to), JSON.stringify(f));
  assert.deepEqual(answer.assignments.find((r) => r[0] === f.andrew_id && r[1] === "95-703"), [f.andrew_id, "95-703", f.to, true]);
  const [fire] = answer.warnings.filter((w) => w.startsWith("Fire limit:"));
  assert.match(fire, /^Fire limit: HBH 1002 is full on MW 9:00AM-10:20AM \(3 seats\)\. Locked placements that are not the Master sheet's own, and were not saved with this room confirmed, put more students there, so the build moved them out; the room can't be overfilled\./);
  assert.ok(fire.endsWith(" To keep a student in a full room, place them by hand and confirm the room."));
  assert.ok(!answer.warnings.some((w) => w.includes("independent check")));
  // ---- the server saves it on a term with no Master seed on file, and the moved row's lock is the fire limit's
  onHead(HAND4);
  const saved = await rebuild(result);
  assert.equal(saved.status, 201, saved.text);
  assert.equal(versionDoc(saved.json.run.id).lockOrigins[`${f.andrew_id}|95-703`], "fire");
  assert.deepEqual(saved.json.run.fireLimit.map((x) => [x.andrewId, x.from, x.to]), [[f.andrew_id, "95-703 A", f.to]]);
  // ---- the Master build's answer (all four kept) on the same term is refused: those are hand locks to the server
  const kept = build();
  onHead(HAND4);
  const refused = await rebuild(kept.result);
  assert.equal(refused.status, 400, refused.text);
  assert.equal(refused.json.code, "over_room");
  assert.match(refused.json.error, /^This build would put more students in a room than it has seats at the same moment: HBH 1002 · 95-703 A, 4 \/ 3 seats \(0 before\)\./);
  assert.equal(env.db.read("terms/t1").headRunId, "r1", "no run");
  // ... and Python's independent check flags it when nothing is protected, and passes the moved answer
  assert.deepEqual(py(CHECK, { dataset: snakeKeys(ds), base: HAND4, result: kept.result.assignments }), ["HBH 1002: 4 students in 3 seats (0 kept)"]);
  assert.deepEqual(py(CHECK, { dataset: snakeKeys(ds), base: HAND4, result: result.assignments }), []);
});

test("a person's move saved with the room confirmed marks the row; the next build keeps 4 of 3, the server accepts it, and the mark carries until the row moves", async () => {
  // the Master sheet's three in A (stored seed and locked head), x00000003 in B; Review moves x00000003 into A, past
  // HBH 1002's three seats, and confirms the room
  const MASTER3 = SEED.filter((r) => r[0] !== "x00000003");
  const rows = fx.assignments().map((r) => (r[1] === "95-703" && MASTER3.some((m) => m[0] === r[0]) ? [r[0], r[1], "95-703 A", true] : r));
  onHead(rows, MASTER3);
  const moveBody = (runId, base, student, to, extra = {}) => ({
    kind: "move", baseVersionId: base, reason: "moved by hand",
    assignments: ungz(versionDoc(runId, base).assignments).map((r) => (r[0] === student && r[1] === "95-703" ? [r[0], r[1], to, true] : r)),
    unplaced: ungz(versionDoc(runId, base).unplaced), summary: fx.SUMMARY, change: { student, course: "95-703" }, ...extra,
  });
  const move = (runId, student, to, extra) => fx.call(versionsRoute, "POST", { email: fx.ERIN, params: { termId: "t1", runId }, body: moveBody(runId, headOf(runId), student, to, extra) }, env);
  assert.equal((await move("r1", "x00000003", "95-703 A")).json.code, "over_room", "asked first");
  const moved = await move("r1", "x00000003", "95-703 A", { confirmOverRoom: [KEY43] });
  assert.equal(moved.status, 201, moved.text);
  const marker = versionDoc("r1").roomConfirmedAt;
  assert.deepEqual(marker, { "x00000003|95-703": "95-703 A" });
  // ---- the next build sends the seed and the marker: the engine keeps all four, nobody moved
  const head = ungz(versionDoc("r1").assignments);
  const { answer, result } = build({ masterSeed: MASTER3, roomConfirmed: [["x00000003", "95-703", "95-703 A"]], assignments: head });
  assert.deepEqual(answer.assignments.filter((r) => r[2] === "95-703 A").map((r) => [r[0], r[3]]).sort(), FOUR.map((a) => [a, true]).sort());
  assert.deepEqual([answer.fire_limit, answer.room_flags.map((x) => [x.room, x.students, x.seats])], [[], [["HBH 1002", 4, 3]]]);
  // without the marker the same head's hand lock is moved
  const bare = build({ masterSeed: MASTER3, assignments: head });
  assert.deepEqual(bare.answer.fire_limit.map((x) => [x.andrew_id, x.from]), [["x00000003", "95-703 A"]]);
  // ---- the server accepts the kept answer: the seed protects three and the marker the fourth
  const saved = await rebuild(result);
  assert.equal(saved.status, 201, saved.text);
  const runId = saved.json.run.id;
  assert.deepEqual(chainOf("schedule.run_created").map((d) => d.overRoomKept), [[KEY43]]);
  // ---- the marker carries to the rebuild's version while the row stays put, and goes once it moves
  assert.deepEqual(versionDoc(runId).roomConfirmedAt, marker);
  const out = await move(runId, "x00000003", "95-703 B");
  assert.equal(out.status, 201, out.text);
  assert.equal(versionDoc(runId).roomConfirmedAt, undefined);
});
