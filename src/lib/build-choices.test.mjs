import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { datasetWithChoices } = await import("./build-choices.ts");

const item = {
  id: "MS-DA|90-819+95-888",
  program: "MS-DA",
  courses: ["90-819", "95-888"],
  options: [
    { course: "90-819", title: "" },
    { course: "95-888", title: "" },
  ],
  sources: [],
};
const ds = () => ({
  v: 1,
  sections: [],
  students: [{ andrewId: "zzstu001", program: "MS-DA" }],
  programs: [{ name: "MS-DA", coreCourses: ["90-819", "95-888"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
  exemptions: {},
  placements: {},
  placementGroups: [{ id: "g", courses: ["90-819", "95-888"], programs: ["MS-DA"] }],
});
/** Round 9: no edited rooms and no unit targets set in the app, unless a test says otherwise. */
const plain = { getRoomCaps: async () => ({ roomCaps: [] }), getTerm: async () => ({ term: {} }) };
// 2026-11-21: an override (the only kind a build applies; a pick saved under the old question has no mark)
const decision = { itemId: item.id, program: "MS-DA", courses: item.courses, pick: "95-888", decidedBy: "e", decidedAt: "t", scope: "item", override: true };

test("2026-11-20 (the owner): an either-or cell with no office pick no longer blocks: it takes the first course by default, so the build runs and nothing is saved (applyChoices leaves the undecided group alone; the engine's required_courses adds the first course)", async () => {
  let saved = 0;
  const d = ds();
  const deps = {
    ...plain,
    getChoices: async () => ({ items: [item], decisions: [] }),
    createDataset: async () => ((saved += 1), { datasetId: "x" }),
  };
  const out = await datasetWithChoices("t1", d, "d1", deps);
  assert.equal(out.dataset, d, "the uploaded dataset is used as is: no pick to write");
  assert.equal(out.datasetId, "d1");
  assert.equal(saved, 0);
});

test("once every choice is picked the picks are saved into a new dataset for the build", async () => {
  const bodies = [];
  const deps = {
    ...plain,
    getChoices: async () => ({ items: [item], decisions: [decision] }),
    createDataset: async (_t, body) => (bodies.push(body), { datasetId: "d2" }),
  };
  const out = await datasetWithChoices("t1", ds(), "d1", deps);
  assert.equal(out.datasetId, "d2");
  assert.equal(out.dataset.placements.zzstu001.g, "95-888");
  assert.equal(bodies.length, 1);
});

test("2026-11-21 (the owner, 'Stop applying them'): a pick saved under the old 'which default' question is never built on, even in the list a build reads", async () => {
  const { datasetForBuild, withUploadAnswers } = await import("./build-choices.ts");
  const { override: _mark, ...old } = decision; // as every pick stored before the change: no override mark
  assert.equal(_mark, true);
  let saved = 0;
  const d = ds();
  // the server answers it under `retired` (store.ts getChoices); a page that put it in `decisions` builds nothing from it
  for (const state of [{ items: [item], decisions: [], retired: [old] }, { items: [item], decisions: [old] }]) {
    const deps = { ...plain, getChoices: async () => state, createDataset: async () => ((saved += 1), { datasetId: "x" }) };
    const out = await datasetWithChoices("t1", d, "d1", deps);
    assert.equal(out.dataset, d, "the uploaded dataset is used as is: the cell takes its first course");
    assert.equal(out.datasetId, "d1");
    // the exempt question and Upload's Exemptions read work on the same dataset
    assert.equal(withUploadAnswers(d, state), d);
    assert.equal(datasetForBuild(d, { roomCaps: [] }, undefined, state), d);
  }
  assert.equal(saved, 0, "no derived dataset is saved");
  // Erin picks it again through the override: it applies
  const again = datasetForBuild(d, { roomCaps: [] }, undefined, { items: [item], decisions: [decision], retired: [] });
  assert.equal(again.placements.zzstu001.g, "95-888");
});

test("no choices at all: the dataset is used as is", async () => {
  const d = ds();
  const deps = { ...plain, getChoices: async () => ({ items: [], decisions: [] }), createDataset: async () => assert.fail("not needed") };
  const out = await datasetWithChoices("t1", d, "d1", deps);
  assert.equal(out.dataset, d);
  assert.equal(out.datasetId, "d1");
});

test("the dataset with the picks is saved as a derived dataset: the term's latest stays the checked files", async () => {
  const bodies = [];
  const deps = {
    ...plain,
    getChoices: async () => ({ items: [item], decisions: [decision] }),
    createDataset: async (_t, body) => (bodies.push(body), { datasetId: "d2" }),
  };
  await datasetWithChoices("t1", ds(), "d1", deps);
  assert.equal(bodies[0].derived, true);
  assert.deepEqual(bodies[0].inputs, {});
});

test("the derived dataset names the checked dataset it was built from (round 8, G01: baseDatasetId)", async () => {
  const bodies = [];
  const deps = {
    ...plain,
    getChoices: async () => ({ items: [item], decisions: [decision] }),
    createDataset: async (_t, body) => (bodies.push(body), { datasetId: "d2" }),
  };
  await datasetWithChoices("t1", ds(), "d1", deps);
  assert.equal(bodies[0].baseDatasetId, "d1");
});

test("round 9: edited room capacities and the term's unit targets go into the derived dataset; none keeps the same one", async () => {
  const withSections = () => ({
    ...ds(),
    placementGroups: [],
    sections: [
      { course: "90-819", section: "A", title: "", units: 12, mini: "F", meetings: [], capacity: 38, enrolled: 0, room: "HBH 1006", roomCapacity: 38, maxEnrollment: 40 },
    ],
  });
  const bodies = [];
  const none = { getChoices: async () => ({ items: [], decisions: [] }), createDataset: async (_t, body) => (bodies.push(body), { datasetId: "d2" }) };
  const same = withSections();
  assert.equal((await datasetWithChoices("t1", same, "d1", { ...none, ...plain })).dataset, same, "nothing to apply");
  const out = await datasetWithChoices("t1", withSections(), "d1", {
    ...none,
    getRoomCaps: async () => ({ roomCaps: [{ key: "HBH1006", room: "HBH 1006", seats: 30, updatedBy: "a@cmu.edu", updatedAt: "t" }] }),
    getTerm: async () => ({ term: { unitTargets: { "MS-DA": 36 } } }),
  });
  assert.equal(out.datasetId, "d2");
  assert.equal(out.dataset.sections[0].capacity, 30, "the smaller of the max 40 and the edited room 30");
  assert.equal(out.dataset.programs[0].coreUnitTarget, 36);
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].derived, true);
  assert.equal(bodies[0].baseDatasetId, "d1");
});

test("round 10 (K4): the term's section maxes apply before the room capacities; none of either keeps the dataset", async () => {
  const sec = (section, extra) => ({ course: "90-819", section, title: "", units: 12, mini: "F", meetings: [], enrolled: 0, ...extra });
  const d = { v: 1, sections: [sec("A", { capacity: 38, maxEnrollment: 40, room: "HBH 1006", roomCapacity: 38 }), sec("B", { capacity: 38, maxEnrollment: 40, room: "HBH 1006", roomCapacity: 38 })], students: [], programs: [], exemptions: {} };
  const bodies = [];
  const deps = (roomCaps, sectionMax) => ({
    getChoices: async () => ({ items: [], decisions: [] }),
    createDataset: async (_t, body) => (bodies.push(body), { datasetId: "d2" }),
    getRoomCaps: async () => ({ roomCaps, ...(sectionMax ? { sectionMax } : {}) }),
    getTerm: async () => ({ term: {} }),
  });
  const caps = [{ key: "HBH1006", room: "HBH 1006", seats: 30, updatedBy: "e", updatedAt: "t" }];
  const out = await datasetWithChoices("t1", d, "d1", deps(caps, { "90-819 A": { max: 20, updatedBy: "e", updatedAt: "t" } }));
  assert.deepEqual(out.dataset.sections.map((s) => s.capacity), [20, 30], "A: its max under the room; B: the edited room under the typed max");
  assert.equal(bodies.at(-1).baseDatasetId, "d1");
  // an older server answers no sectionMax: the room capacities alone
  assert.deepEqual((await datasetWithChoices("t1", d, "d1", deps(caps))).dataset.sections.map((s) => s.capacity), [30, 30]);
  const same = await datasetWithChoices("t1", d, "d1", deps([], {}));
  assert.equal(same.dataset, d);
  assert.equal(same.datasetId, "d1");
});

test("round 11: the term's section rooms apply before the maxes and the capacities (a moved section's limit is its new room's); none keeps the dataset", async () => {
  const sec = (section, extra) => ({ course: "90-819", section, title: "", units: 12, mini: "F", meetings: [], enrolled: 0, ...extra });
  const d = {
    v: 1,
    recordsMax: true,
    rooms: [{ room: "HBH 1006", seats: 38 }, { room: "HBH 2003", seats: 60 }],
    sections: [sec("A", { capacity: 38, maxEnrollment: 40, room: "HBH 1006", roomCapacity: 38 }), sec("B", { capacity: 38, maxEnrollment: 40, room: "HBH 1006", roomCapacity: 38 })],
    students: [],
    programs: [],
    exemptions: {},
  };
  const bodies = [];
  const deps = (answer) => ({
    getChoices: async () => ({ items: [], decisions: [] }),
    createDataset: async (_t, body) => (bodies.push(body), { datasetId: "d2" }),
    getRoomCaps: async () => ({ roomCaps: [], ...answer }),
    getTerm: async () => ({ term: {} }),
  });
  const moved = { "90-819 A": { room: "HBH 2003", updatedBy: "e", updatedAt: "t" } };
  // A moved to HBH 2003 (60): its max 50 set here is under the room; the HBH 1006 capacity 30 no longer touches it
  const caps = [{ key: "HBH1006", room: "HBH 1006", seats: 30, updatedBy: "e", updatedAt: "t" }];
  const out = await datasetWithChoices("t1", d, "d1", deps({ roomCaps: caps, sectionMax: { "90-819 A": { max: 50, updatedBy: "e", updatedAt: "t" } }, sectionRoom: moved }));
  assert.deepEqual(out.dataset.sections.map((s) => [s.room, s.roomCapacity, s.capacity]), [["HBH 2003", 60, 50], ["HBH 1006", 30, 30]]);
  assert.equal(bodies.at(-1).baseDatasetId, "d1");
  // the room alone: the limit is worked out again from the new room's seats
  assert.deepEqual((await datasetWithChoices("t1", d, "d1", deps({ sectionRoom: moved }))).dataset.sections.map((s) => s.capacity), [40, 38]);
  // a saved room equal to the uploaded one, through the whole chain: the same dataset and id
  const same = await datasetWithChoices("t1", d, "d1", deps({ sectionRoom: { "90-819 A": { room: "hbh-1006", updatedBy: "e", updatedAt: "t" } } }));
  assert.equal(same.dataset, d);
  assert.equal(same.datasetId, "d1");
  // a dataset from before round 9 (no recordsMax, no typed max): only the room first gives the max 50 under the new
  // room's 60; the max first would be held to the old room's 38 (withSectionMax uses the uploaded roomCapacity and
  // withRoomCaps only lowers)
  const old = { ...d, sections: [sec("A", { capacity: 38, room: "HBH 1006", roomCapacity: 38 }), sec("B", { capacity: 38, room: "HBH 1006", roomCapacity: 38 })] };
  delete old.recordsMax;
  const oldOut = await datasetWithChoices("t1", old, "d1", deps({ sectionMax: { "90-819 A": { max: 50, updatedBy: "e", updatedAt: "t" } }, sectionRoom: moved }));
  assert.deepEqual(oldOut.dataset.sections.map((s) => [s.room, s.roomCapacity, s.capacity]), [["HBH 2003", 60, 50], ["HBH 1006", 38, 38]]);
  // an older server answers no sectionRoom: as before
  assert.equal((await datasetWithChoices("t1", d, "d1", deps({}))).dataset, d);
});

// ---------- 2026-11-20 (the owner, either-or exemptions): the saved answers, per program and cell, on the dataset ----------
test("either-or exemptions: the term's saved exempt answers are written on the dataset the build uses", async () => {
  const { datasetForBuild } = await import("./build-choices.ts");
  const d = ds();
  const none = { items: [], decisions: [] };
  // no rules: the same object (datasetForBuild is a no-op); a bare program is not a cell key, so it is not applied
  assert.equal(datasetForBuild(d, { roomCaps: [] }, undefined, none, { use: false, locked: new Set() }, {}), d);
  assert.equal(datasetForBuild(d, { roomCaps: [] }, undefined, none, { use: false, locked: new Set() }, { "MS-DA": "first_only" }), d);
  const key = "MS-DA|90-819;95-888";
  const out = datasetForBuild(d, { roomCaps: [] }, undefined, none, { use: false, locked: new Set() }, { [key]: "first_only" });
  assert.deepEqual(out.exemptRules, { [key]: "first_only" });
  // datasetWithChoices reads the answers from getTerm and writes them on the derived dataset the run points at
  const on = await datasetWithChoices("t1", d, "d1", {
    getChoices: async () => none,
    createDataset: async () => ({ datasetId: "d2" }),
    getRoomCaps: async () => ({ roomCaps: [] }),
    getTerm: async () => ({ term: { exemptRules: { [key]: "first_only" } } }),
  });
  assert.equal(on.datasetId, "d2");
  assert.deepEqual(on.dataset.exemptRules, { [key]: "first_only" });
});

// ---------- 2026-11-20 (the build plan 4): students' preferred courses, with the term's setting ----------
test("an approved rule carries its pin through reordering and yields to an explicit term answer", async () => {
  const { datasetForBuild } = await import("./build-choices.ts");
  const source = ds();
  const key = "MS-DA|90-819;95-888";
  const proposalId = "e".repeat(64);
  const approved = {
    "MS-DA|95-888;90-819": { rule: "first_only", proposalId },
    "BIDA|90-819;95-888": { rule: "whole", proposalId: "c".repeat(64) },
  };
  const build = (termRules) => datasetForBuild(source, { roomCaps: [] }, undefined, { items: [], decisions: [] }, undefined, termRules, approved);
  assert.deepEqual(build(undefined).exemptRules, { [key]: "first_only" });
  assert.deepEqual(build(undefined).exemptionApprovalIds, { [key]: proposalId });
  assert.deepEqual(build({ [key]: "whole" }).exemptRules, { [key]: "whole" });
  assert.ok(!build({ [key]: "whole" }).exemptionApprovalIds);
  const disagree = datasetForBuild(source, { roomCaps: [] }, undefined, { items: [], decisions: [] }, undefined, undefined, {
    ...approved, [key]: { rule: "whole", proposalId: "d".repeat(64) },
  });
  assert.equal(disagree.exemptRules, undefined);
  assert.equal(disagree.exemptionApprovalIds, undefined);
  assert.ok(!source.exemptRules && !source.exemptionApprovalIds);
});

const prefDs = () => ({
  ...ds(),
  sections: ["90-819 A", "95-888 A"].map((k) => {
    const [course, section] = k.split(" ");
    return { course, section, title: course, units: 12, mini: "F", meetings: [{ days: "M", start: 540, end: 620 }], capacity: 40, enrolled: 0 };
  }),
  preferences: { zzstu001: ["90-819"] },
});
const noRooms = { roomCaps: [] };

test("preferences: with the setting off or not given, datasetForBuild is as before (the same object)", async () => {
  const { datasetForBuild } = await import("./build-choices.ts");
  const d = prefDs();
  const none = { items: [], decisions: [] };
  assert.equal(datasetForBuild(d, noRooms, undefined, none), d);
  assert.equal(datasetForBuild(d, noRooms, undefined, none, { use: false, locked: new Set() }), d);
});

test("preferences: with the setting on, the preference marks the course and the program pick no longer reaches the student", async () => {
  const { datasetForBuild } = await import("./build-choices.ts");
  const out = datasetForBuild(prefDs(), noRooms, undefined, { items: [item], decisions: [decision] }, { use: true, locked: new Set() });
  assert.equal(out.placements.zzstu001["course_90-819"], "90-819");
  assert.equal(out.placements.zzstu001.g, undefined, "the pick 95-888 stays off a student settled on file");
  // the setting off: the pick reaches them as before
  const off = datasetForBuild(prefDs(), noRooms, undefined, { items: [item], decisions: [decision] }, { use: false, locked: new Set() });
  assert.equal(off.placements.zzstu001.g, "95-888");
  assert.equal(off.placements.zzstu001["course_90-819"], undefined);
});

test("preferences: a locked row in the set blocks the mark", async () => {
  const { datasetForBuild } = await import("./build-choices.ts");
  const { pairOf } = await import("./final-check.ts");
  const d = prefDs();
  const out = datasetForBuild(d, noRooms, undefined, { items: [], decisions: [] }, { use: true, locked: new Set([pairOf("zzstu001", "95-888")]) });
  assert.equal(out, d);
});

test("preferences: Erin's answer on Upload for the same requirement comes first", async () => {
  const { datasetForBuild } = await import("./build-choices.ts");
  const q = {
    id: "zzstu001|90-819+95-888", kind: "unreadable", andrewId: "zzstu001", courses: ["90-819", "95-888"], label: "Python",
    options: [{ id: "exempt", label: "Exempt" }, { id: "takes:95-888", label: "Takes 95-888" }], cells: [], fingerprint: "f1",
  };
  const sheet = { questions: [q], answers: [{ questionId: q.id, answer: "takes:95-888", fingerprint: "f1" }] };
  const out = datasetForBuild(prefDs(), noRooms, undefined, { items: [], decisions: [], sheet }, { use: true, locked: new Set() });
  assert.equal(out.placements.zzstu001["course_95-888"], "95-888");
  assert.equal(out.placements.zzstu001["course_90-819"], undefined);
});

test("preferences: datasetWithChoices reads the term's setting and passes the locks", async () => {
  const bodies = [];
  const deps = (on) => ({
    getChoices: async () => ({ items: [], decisions: [] }),
    createDataset: async (_t, body) => (bodies.push(body), { datasetId: "d2" }),
    getRoomCaps: async () => ({ roomCaps: [] }),
    getTerm: async () => ({ term: { settingsDefaults: on ? { usePreferences: true } : {} } }),
  });
  const d = prefDs();
  assert.equal((await datasetWithChoices("t1", d, "d1", deps(false))).dataset, d);
  const on = await datasetWithChoices("t1", d, "d1", deps(true));
  assert.equal(on.datasetId, "d2");
  assert.equal(on.dataset.placements.zzstu001["course_90-819"], "90-819");
  const { pairOf } = await import("./final-check.ts");
  assert.equal((await datasetWithChoices("t1", d, "d1", deps(true), new Set([pairOf("zzstu001", "90-819")]))).dataset, d);
});

test("preferences: datasetWithChoices returns the setting its own read applied", async () => {
  const deps = (on) => ({
    getChoices: async () => ({ items: [], decisions: [] }),
    createDataset: async () => ({ datasetId: "d2" }),
    getRoomCaps: async () => ({ roomCaps: [] }),
    getTerm: async () => ({ term: { settingsDefaults: on ? { usePreferences: true } : {} } }),
  });
  assert.equal((await datasetWithChoices("t1", prefDs(), "d1", deps(false))).usePreferences, false);
  const on = await datasetWithChoices("t1", prefDs(), "d1", deps(true));
  assert.equal(on.usePreferences, true);
  assert.equal(on.dataset.placements.zzstu001["course_90-819"], "90-819");
});
