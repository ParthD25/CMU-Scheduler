// 2026-11-09 (the owner's room rule, scheduler/room_moves.py): a meeting the engine moved to a free room is saved with
// the run's dataset (a derived dataset of the latest upload), so every reader of the run sees the room it was placed
// into. The uploaded dataset is never changed, and a build with no move keeps the dataset it was built on.
// Re-pinned 2026-11-11 (PR 4b-1): the engine no longer moves a room on its own; the sections it sends back are the ones
// Erin's saved decisions moved (the term's decisions go to the engine with every build), and the run records the ids of
// the decisions that applied instead of the engine's moves. The rest (the derived dataset, the readers) is as it was.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import "./ts-resolve.mjs";

const { withEngineRooms, datasetWithRoomMoves } = await import("./build-choices.ts");
const { buildAndSaveRun } = await import("./build-schedule.ts");

const D1 = {
  course: "95-796",
  section: "D1",
  title: "",
  units: 6,
  mini: "1",
  meetings: [
    { days: "F", start: 570, end: 650 },
    { days: "MW", start: 570, end: 650, room: "HBH 1206", roomCapacity: 60 },
  ],
  capacity: 44,
  enrolled: 2,
  room: "HBH A301",
  roomCapacity: 150,
  maxEnrollment: 44,
};
const A = { course: "95-896", section: "A", title: "", units: 12, mini: "F", meetings: [{ days: "MW", start: 570, end: 650 }], capacity: 45, enrolled: 0, room: "HBH 1206", roomCapacity: 60, maxEnrollment: 45 };
const dataset = () => ({
  v: 1,
  recordsMax: true,
  sections: [structuredClone(D1), structuredClone(A)],
  students: [{ andrewId: "x00000001", program: "BIDA" }],
  programs: [{ name: "BIDA", coreCourses: ["95-896"], coreUnitTarget: 12, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
  exemptions: {},
});
// the term's decision and the engine's answer, camelCase as api.engine gives it: the decision applied and the section
// it moved, whole
const DECISION = { id: "95-796 D1|MW|570|650|1|HBH1206", section: "95-796 D1", days: "MW", start: 570, end: 650, mini: "1", fromRoom: "HBH 1206", toRoom: "HBH 1005", acceptedBy: "erin@example.edu", acceptedAt: "2026-11-11T12:00:00.000Z" };
const APPLIED = { id: DECISION.id, section: "95-796 D1", status: "applies", why: "moves to HBH 1005" };
const MOVED = { ...structuredClone(D1), meetings: [{ days: "F", start: 570, end: 650 }, { days: "MW", start: 570, end: 650, room: "HBH 1005", roomCapacity: 48 }] };

describe("withEngineRooms", () => {
  test("no move: the same dataset object", () => {
    const ds = dataset();
    assert.equal(withEngineRooms(ds, []), ds);
    assert.equal(withEngineRooms(ds, undefined), ds);
  });

  test("the moved meeting takes its new room and seats; times, the other meeting and every other field stay", () => {
    const ds = dataset();
    const before = structuredClone(ds);
    const out = withEngineRooms(ds, [MOVED]);
    assert.notEqual(out, ds);
    assert.deepEqual(ds, before, "the dataset passed in is never changed");
    const d1 = out.sections[0];
    assert.deepEqual(d1.meetings, [{ days: "F", start: 570, end: 650 }, { days: "MW", start: 570, end: 650, room: "HBH 1005", roomCapacity: 48 }]);
    assert.equal(d1.room, "HBH A301");
    assert.equal(d1.capacity, 44);
    assert.equal(out.sections[1], ds.sections[1], "a section that did not move is the same object");
    assert.deepEqual({ ...d1, meetings: undefined }, { ...before.sections[0], meetings: undefined });
  });

  test("a section whose only meeting moved takes the engine's own room, seats and limit", () => {
    const ds = dataset();
    const engine = { ...A, room: "HBH 2003", roomCapacity: 70, capacity: 45, meetings: [{ days: "MW", start: 570, end: 650, room: "HBH 2003", roomCapacity: 70 }] };
    const a = withEngineRooms(ds, [engine]).sections[1];
    assert.deepEqual([a.room, a.roomCapacity, a.capacity, a.meetings[0].room, a.meetings[0].roomCapacity], ["HBH 2003", 70, 45, "HBH 2003", 70]);
  });
});

describe("datasetWithRoomMoves", () => {
  test("a move: saved as a derived dataset of the latest upload; none: nothing saved", async () => {
    const posted = [];
    const deps = { createDataset: async (t, body) => (posted.push([t, body]), { datasetId: "dMoved" }) };
    const built = { dataset: dataset(), datasetId: "dPicks" };
    assert.equal(await datasetWithRoomMoves("t1", built, "d1", { movedSections: [] }, deps), built);
    assert.equal(posted.length, 0);
    const out = await datasetWithRoomMoves("t1", built, "d1", { movedSections: [MOVED] }, deps);
    assert.equal(out.datasetId, "dMoved");
    assert.equal(posted.length, 1);
    const [term, body] = posted[0];
    assert.equal(term, "t1");
    assert.equal(body.derived, true);
    assert.equal(body.baseDatasetId, "d1", "the base is the latest upload, which createRun checks");
    assert.equal(body.dataset.sections[0].meetings[1].room, "HBH 1005");
  });
});

describe("a build saves its run on the moved rooms", () => {
  const TERM = { id: "t1", name: "Fall 2027", status: "open", programsInScope: [], settingsDefaults: {}, headRunId: null, headRun: null, dataMode: "test" };
  const SUMMARY = { students: 1, assignments: 1, hardConflicts: 0, unplaced: 0, maxSectionSpread: 0, overCapacitySections: 0, studentsWithLongDays: 0, meanMiniImbalanceUnits: 0 };
  const RESULT = { assignments: [["x00000001", "95-896", "95-896 A", false]], unplaced: [], summary: SUMMARY, warnings: [], settings: {}, timings: {}, timingMs: 12, practice: true, roomDecisions: [APPLIED], movedSections: [MOVED] };
  const world = (result) => {
    const seen = { datasets: [], createRun: [], archive: [] };
    const deps = {
      choices: {
        getChoices: async () => ({ items: [], decisions: [] }),
        createDataset: async (_t, body) => (seen.datasets.push(body), { datasetId: `d${seen.datasets.length + 1}` }),
        getRoomCaps: async () => ({ roomCaps: [], roomDecisions: { [DECISION.id]: DECISION } }),
        getTerm: async () => ({ term: {} }),
      },
      engine: async () => result,
      // EGM review (2026-11-11): every build runs the room check first; nothing open here
      roomCheck: async () => ({ decisions: [], recommendations: [], unfitRooms: [], problems: [], verdict: {} }),
      createRun: async (_t, body) => (seen.createRun.push(body), { run: { id: "r1", number: 1, status: "test", practice: true, summary: SUMMARY }, version: { id: "v1", number: 1 } }),
      getDataset: async () => ({}),
      toast: () => {},
      archive: async (o) => void seen.archive.push(o),
    };
    return { seen, deps };
  };

  test("decided: the engine is given the term's decisions; the run, its record and its filing point at the dataset with the new room", async () => {
    const { seen, deps } = world(RESULT);
    const sent = [];
    const engine = deps.engine;
    deps.engine = async (body) => (sent.push(body), engine(body));
    await buildAndSaveRun({ term: TERM, dataset: dataset(), datasetId: "d1" }, deps);
    assert.deepEqual(sent[0].roomDecisions, [{ section: "95-796 D1", days: "MW", start: 570, end: 650, mini: "1", fromRoom: "HBH 1206", toRoom: "HBH 1005" }], "the engine reads the meeting and the rooms, nothing else");
    assert.equal(seen.datasets.length, 1);
    assert.equal(seen.datasets[0].baseDatasetId, "d1");
    assert.equal(seen.createRun[0].datasetId, "d2");
    assert.deepEqual(seen.createRun[0].roomDecisions, [DECISION.id], "the ids applied; the server records its own copy");
    assert.equal(seen.createRun[0].roomMoves, undefined, "never the engine's moves: it makes none");
    assert.equal(seen.createRun[0].roomFlags, undefined);
    assert.equal(seen.archive[0].datasetId, "d2");
    assert.equal(seen.archive[0].dataset.sections[0].meetings[1].room, "HBH 1005");
  });

  test("nothing decided (or a decision that no longer fits): the run is on the dataset it was built on", async () => {
    const { seen, deps } = world({ ...RESULT, roomDecisions: [{ ...APPLIED, status: "no_fit", why: "no longer fits; decide again" }], movedSections: [] });
    await buildAndSaveRun({ term: TERM, dataset: dataset(), datasetId: "d1" }, deps);
    assert.equal(seen.datasets.length, 0);
    assert.equal(seen.createRun[0].datasetId, "d1");
    assert.equal(seen.createRun[0].roomDecisions, undefined, "a decision that did not apply is no part of the run's record");
  });

  test("the rooms only the sheet names follow the Rooms page before the engine sees them (review finding)", async () => {
    const sent = [];
    const { deps } = world({ ...RESULT, roomDecisions: [], movedSections: [] });
    deps.engine = async (body) => (sent.push(body), { ...RESULT, roomDecisions: [], movedSections: [] });
    deps.choices.getRoomCaps = async () => ({
      // HBH 1214 was taken off the rooms on file; HBH 1005 is on file with its seats edited to 20; HBH 3001 was added
      roomCaps: [{ key: "HBH1005", room: "HBH 1005", seats: 20 }, { key: "HBH3001", room: "HBH 3001", seats: 90 }],
      roomSheet: { rooms: [{ room: "HBH 1005", seats: 48 }, { room: "HBH 2009", seats: 70 }] },
    });
    const ds = { ...dataset(), rooms: [{ room: "HBH 1214", seats: 40 }, { room: "HBH 1005", seats: 48 }] };
    await buildAndSaveRun({ term: TERM, dataset: ds, datasetId: "d1" }, deps);
    assert.deepEqual(sent[0].dataset.rooms, [{ room: "HBH 1005", seats: 20 }, { room: "HBH 2009", seats: 70 }, { room: "HBH 3001", seats: 90 }]);
    assert.deepEqual(ds.rooms, [{ room: "HBH 1214", seats: 40 }, { room: "HBH 1005", seats: 48 }], "the upload is never changed");
  });
});

describe("withRoomsOnFile", async () => {
  const { withRoomsOnFile } = await import("./rooms.ts");
  test("no rooms on file and no saved capacity: the same object; a section's own room is never added from a capacity", () => {
    const ds = { ...dataset(), rooms: [{ room: "HBH 1214", seats: 40 }] };
    assert.equal(withRoomsOnFile(ds, null, []), ds);
    assert.equal(withRoomsOnFile(ds, undefined, [{ key: "HBH1206", room: "HBH 1206", seats: 30 }]), ds, "HBH 1206 is a section's room: withRoomCaps seats it");
    assert.equal(withRoomsOnFile(ds, { rooms: [{ room: "HBH 1214", seats: 40 }] }, []), ds, "the same rows: the same object");
  });
  test("the last room removed leaves no rows; a saved capacity keeps a room the sheet dropped", () => {
    const ds = { ...dataset(), rooms: [{ room: "HBH 1214", seats: 40 }] };
    assert.equal("rooms" in withRoomsOnFile(ds, { rooms: [] }, []), false);
    assert.deepEqual(withRoomsOnFile(ds, { rooms: [] }, [{ key: "HBH1214", room: "HBH 1214", seats: 35 }]).rooms, [{ room: "HBH 1214", seats: 35 }]);
  });
});

describe("the figure and the save gate read the run's moved rooms", async () => {
  const { overMaxEvents, sectionGroupLoads } = await import("./over-max.ts");
  const { saveSeats, OVER_ROOM, OVER_MAX } = await import("./validator.ts");
  const rows = [
    ...Array.from({ length: 40 }, (_, i) => [`d${i}`, "95-796", "95-796 D1", true]),
    ...Array.from({ length: 54 }, (_, i) => [`a${i}`, "95-896", "95-896 A", true]),
  ];
  const plus = [...rows, ["x0", "95-896", "95-896 A", false]];

  test("on the uploaded rooms HBH 1206 is past its seats and a save into it is refused", () => {
    const ds = dataset();
    const rooms = overMaxEvents(ds.sections, rows, true).filter((e) => e.kind === "room");
    assert.deepEqual(rooms.map((e) => [e.load, e.capacity]), [[96, 60]]);
    const v = saveSeats(sectionGroupLoads(ds.sections, rows, true), sectionGroupLoads(ds.sections, plus, true), ds.sections);
    assert.ok(v.reasons.some((r) => r.code === OVER_ROOM));
  });

  test("on the moved rooms no room is past its seats, and a seat past the max is the ordinary confirmable one", () => {
    const ds = withEngineRooms(dataset(), [MOVED]);
    assert.deepEqual(overMaxEvents(ds.sections, rows, true).filter((e) => e.kind === "room"), []);
    const v = saveSeats(sectionGroupLoads(ds.sections, rows, true), sectionGroupLoads(ds.sections, plus, true), ds.sections);
    assert.deepEqual(v.reasons.map((r) => r.code), [OVER_MAX]);
  });
});
