// node --test src/lib/upload-gate.test.mjs: the Upload page's pure rules for the owner's upload lifecycle
// (2026-11-05). The first setup of a workspace needs every school workbook once; afterwards the Master sheet and the
// Conflict Sheets are needed every term, the Curriculum map until core lists are on file, the Room capacity workbook
// never again once rooms are on file. A checked dataset with a program that has no core list never builds.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import "./ts-resolve.mjs";

const { buildBlockedReason, canBuildFrom, isFirstSetup, programsWithoutCores, requiredSchoolSlots, roomSlotNote } = await import(
  "../app/(app)/upload/upload-state.ts"
);
const { roomSheetOf, roomSheetRooms, roomsOnFileCount } = await import("./rooms.ts");

const keys = (list) => list.map((d) => d.key);
const file = { name: "x.xlsx" };

describe("requiredSchoolSlots: what a Build still needs", () => {
  it("the first setup (nothing on file) needs all four workbooks once", () => {
    const need = requiredSchoolSlots({}, { rooms: 0, programs: 0 });
    assert.deepEqual(keys(need), ["master_sheet", "conflict_sheets", "curriculum_map", "room_capacity"]);
    assert.ok(need.every((d) => d.label && d.why));
    assert.match(need.find((d) => d.key === "room_capacity").why, /no rooms on file/);
    assert.equal(isFirstSetup({ rooms: 0, programs: 0 }), true);
  });
  it("a returning term with rooms and cores on file needs only its Master sheet and Conflict Sheets", () => {
    const onFile = { rooms: 42, programs: 12 };
    assert.deepEqual(keys(requiredSchoolSlots({}, onFile)), ["master_sheet", "conflict_sheets"]);
    assert.deepEqual(requiredSchoolSlots({ master_sheet: file, conflict_sheets: file }, onFile), [], "the happy path asks for nothing more");
    assert.equal(isFirstSetup(onFile), false);
  });
  it("staged workbooks drop off the list; a workbook is never asked for twice", () => {
    const onFile = { rooms: 0, programs: 0 };
    assert.deepEqual(keys(requiredSchoolSlots({ room_capacity: file, curriculum_map: file }, onFile)), ["master_sheet", "conflict_sheets"]);
    assert.deepEqual(requiredSchoolSlots({ master_sheet: file, conflict_sheets: file, curriculum_map: file, room_capacity: file }, onFile), []);
  });
  it("rooms saved on the Rooms page count as rooms on file; cores copied from the previous term count as cores on file", () => {
    assert.deepEqual(keys(requiredSchoolSlots({}, { rooms: 1, programs: 0 })), ["master_sheet", "conflict_sheets", "curriculum_map"]);
    assert.deepEqual(keys(requiredSchoolSlots({}, { rooms: 0, programs: 3 })), ["master_sheet", "conflict_sheets", "room_capacity"]);
    assert.equal(isFirstSetup({ rooms: 1, programs: 0 }), false);
  });
});

describe("the Build gate with the lifecycle rules", () => {
  const base = {
    termOpen: true,
    canValidate: false,
    hasSchoolStaged: true,
    hasSavedDataset: false,
    slotsFilled: false,
    convertFailed: false,
    programCodesPending: 0,
    resultFailed: false,
    modeBlock: false,
    choicesSaving: false,
  };
  it("missing workbooks keep Build off and are named in the reason", () => {
    const missingDocs = requiredSchoolSlots({ master_sheet: file }, { rooms: 0, programs: 0 });
    assert.equal(canBuildFrom({ ...base, missingDocs }), false);
    assert.equal(buildBlockedReason({ ...base, missingDocs }), "Still needed: Conflict Sheets, Curriculum map and Room capacity (see the checklist above).");
    assert.equal(buildBlockedReason({ ...base, missingDocs: missingDocs.slice(0, 1) }), "Still needed: Conflict Sheets (see the checklist above).");
    assert.equal(canBuildFrom({ ...base, missingDocs: [] }), true);
    assert.equal(canBuildFrom(base), true, "a page that knows nothing about the rule builds as before");
  });
  it("PR #131 review: until the rooms on file are known the gate fails closed, with the reason", () => {
    // before, missingDocs stayed empty while GET rooms was loading or had failed, so a first setup could build without
    // its workbooks and a returning term's convert ran with no room sheet
    assert.equal(canBuildFrom({ ...base, missingDocs: [], docsUnknown: "loading" }), false);
    assert.equal(buildBlockedReason({ ...base, missingDocs: [], docsUnknown: "loading" }), "Checking what is on file for this workspace…");
    assert.equal(canBuildFrom({ ...base, missingDocs: [], docsUnknown: "failed" }), false);
    assert.match(buildBlockedReason({ ...base, missingDocs: [], docsUnknown: "failed" }), /Couldn't read the rooms on file/);
    assert.equal(canBuildFrom({ ...base, missingDocs: [], docsUnknown: undefined }), true);
  });
  it("a program with no core list keeps Build off until the Curriculum map is dropped", () => {
    const g = { ...base, coresMissing: ["BIDA", "MISM"] };
    assert.equal(canBuildFrom(g), false);
    assert.equal(buildBlockedReason(g), "2 programs have no core list on file (BIDA, MISM). Drop the Curriculum map, then Build schedule.");
    assert.equal(buildBlockedReason({ ...base, coresMissing: ["BIDA"] }), "A program has no core list on file (BIDA). Drop the Curriculum map, then Build schedule.");
  });
  it("the older reasons still come first", () => {
    const g = { ...base, convertFailed: true, missingDocs: requiredSchoolSlots({}, { rooms: 0, programs: 0 }) };
    assert.match(buildBlockedReason(g), /^The last convert/);
  });
});

describe("programsWithoutCores", () => {
  const ds = {
    students: [
      { program: "BIDA" },
      { program: "bida" },
      { program: "MISM" },
      { program: "AIM" },
      { program: "" },
    ],
    programs: [
      { name: "BIDA", coreCourses: ["95-703"] },
      { name: "MISM", coreCourses: [] },
    ],
  };
  it("names each program with students but no (or an empty) core list, once, sorted", () => {
    assert.deepEqual(programsWithoutCores(ds), ["AIM", "MISM"]);
  });
  it("programs in scope only, when the term has a scope", () => {
    assert.deepEqual(programsWithoutCores(ds, ["BIDA", "MISM"]), ["MISM"]);
    assert.deepEqual(programsWithoutCores(ds, ["bida"]), []);
    assert.deepEqual(programsWithoutCores({ students: [], programs: [] }), []);
  });
});

describe("the Room capacity card's note", () => {
  it("rooms on file: optional, with where they came from", () => {
    const note = roomSlotNote({ rooms: [1, 2, 3], termName: "Fall 2026", uploadedAt: "2026-11-05T12:00:00.000Z", filename: "Room_Capacity_F26.xlsx" }, 0);
    assert.equal(note.required, false);
    assert.match(note.text, /^Optional: 3 rooms on file for this workspace \(Room_Capacity_F26\.xlsx, uploaded with Fall 2026, Nov 5, 2026\)\. Build reuses them/);
    assert.match(roomSlotNote({ rooms: [1] }, 0).text, /^Optional: 1 room on file for this workspace\. Build reuses them/);
  });
  it("saved capacities alone: optional, but asks for the sheet once", () => {
    const note = roomSlotNote(null, 2);
    assert.equal(note.required, false);
    assert.match(note.text, /2 rooms saved on the Rooms page; no room sheet on file yet/);
  });
  it("nothing on file: needed for the first setup", () => {
    const note = roomSlotNote(null, 0);
    assert.equal(note.required, true);
    assert.match(note.text, /^Needed for the first setup/);
  });
});

describe("rooms.ts: the rooms on file as stored", () => {
  it("roomSheetOf reads the stored document and drops what isn't a room", () => {
    assert.equal(roomSheetOf(null), null);
    assert.equal(roomSheetOf({ rooms: [] }), null);
    assert.equal(roomSheetOf({ rooms: [{ room: "--", seats: 3 }] }), null, "a room with no letters or digits is no room");
    const sheet = roomSheetOf({
      rooms: [{ room: " HBH 1006 ", seats: 38 }, { room: "hbh-1006", seats: 40 }, { room: "HBH A301", seats: 0 }, { room: "HBH 1002", seats: 63.5 }, "x", { room: "HBH 1004", seats: 30 }],
      filename: "Rooms.xlsx",
      termId: "t1",
      termName: "Fall 2027",
      datasetId: "d1",
      uploadedBy: "erin@school.edu",
      uploadedAt: "2026-11-05T00:00:00.000Z",
      extra: 1,
    });
    assert.deepEqual(sheet, {
      rooms: [{ room: "HBH 1006", seats: 38 }, { room: "HBH 1004", seats: 30 }],
      filename: "Rooms.xlsx",
      termId: "t1",
      termName: "Fall 2027",
      datasetId: "d1",
      uploadedBy: "erin@school.edu",
      uploadedAt: "2026-11-05T00:00:00.000Z",
    });
    assert.deepEqual(roomSheetOf({ rooms: [{ room: "HBH 1", seats: 1 }] }), { rooms: [{ room: "HBH 1", seats: 1 }], filename: "", termId: "", termName: "", datasetId: "", uploadedBy: "", uploadedAt: "" });
  });
  it("roomSheetRooms keeps at most 2,000 rows and the dataset's seat bound", () => {
    const many = Array.from({ length: 2005 }, (_, i) => ({ room: `R ${i}`, seats: 10 }));
    assert.equal(roomSheetRooms(many).length, 2000);
    assert.deepEqual(roomSheetRooms([{ room: "HBH 1", seats: 100_000 }, { room: "HBH 2", seats: 100_001 }]), [{ room: "HBH 1", seats: 100_000 }]);
    assert.deepEqual(roomSheetRooms([{ room: "HBH 1006", seats: 99 }, { room: "hbh-1006", seats: 38 }]), [{ room: "HBH 1006", seats: 38 }], "a room listed twice keeps the smaller seats");
  });
  it("roomsOnFileCount counts rooms on file and saved capacities once each", () => {
    const sheet = { rooms: [{ room: "HBH 1006", seats: 38 }, { room: "HBH 1004", seats: 30 }] };
    assert.equal(roomsOnFileCount(sheet, [{ key: "HBH1006", room: "HBH 1006", seats: 30 }, { key: "HBH9999", room: "HBH 9999", seats: 12 }]), 3);
    assert.equal(roomsOnFileCount(null, []), 0);
    assert.equal(roomsOnFileCount(null, [{ key: "", room: "hbh 1", seats: 5 }]), 1);
  });
});
