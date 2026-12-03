// Test fixture for the staff Ask (round 8.1; node:test only, not a *.test.mjs file). Synthetic ids (test0001 …) and
// names ("Test Student 001"); no real data. One term's dataset where a section no program lists is over its max only
// because it shares a room and time with one that is placed in:
//   94-804 A  MW 9:00   HBH 1002  max 30  test0001 … test0030 (BIDA lists 94-804)
//   94-704 A  MW 9:00   HBH 1002  max 1   2 seats taken outside the run; no program lists 94-704, nobody is placed in
//             it: 32 / 31 counted with 94-804 A against their shared max, 30 + 1 (round 9, QA D1: the sum of their
//             maxes), and 94-804 A is 32 / 31 too, as the Dashboard counts
//   95-703 A  TR 9:00   HBH 2008  max 2   test0001, test0002: at its max, not over
//   95-703 B  TR 13:00  HBH 2009  max 40  test0004
//   95-703 C  F 9:00    HBH 2010  max 5   empty
//   test0003 still needs 95-703 (unplaced); test0005 … test0030 have no 95-703 in their plan.
// Opt-in (round 8.2, `{ policy: true }`): an either/or pair, as the demo build has it, for the review's "move test0004,
// test0007, test0022 and test0025 from 90-713 A to 90-714 A":
//   90-713 A  MW 12:30  HBH 1005  max 50  test0004, test0007, test0022, test0025
//   90-714 A  TR 12:30  HBH 1006  max 60  empty; it overlaps 95-703 B (TR 13:00), so test0004 can't switch to it
//   BIDA lists both as cores and one placement group holds them, so a 90-713 student may switch to 90-714.
import { gzipSync } from "node:zlib";

export const pad = (i) => String(i).padStart(4, "0");
export const tid = (i) => `test${pad(i)}`;
export const tname = (i) => `Test Student ${String(i).padStart(3, "0")}`;

const MW9 = [{ days: "MW", start: 540, end: 620 }];
const sec = (course, section, room, meetings, capacity, enrolled = 0, title = course) => ({ course, section, title, units: 12, mini: "F", meetings, capacity, enrolled, room });

/** The four students the opt-in policy block places in 90-713 A (round 8.2). */
export const POLICY_IDS = [4, 7, 22, 25].map(tid);
const at1230 = (days) => [{ days, start: 750, end: 830 }];

/** The dataset; `extra` students are added at the end (a newer upload); `policy` adds the 90-713 / 90-714 pair. */
export function sharedRoomDataset({ extra = [], policy = false } = {}) {
  const students = Array.from({ length: 30 }, (_, i) => ({ andrewId: tid(i + 1), program: "BIDA", name: tname(i + 1) }));
  return {
    v: 1,
    sections: [
      sec("94-804", "A", "HBH 1002", MW9, 30, 0, "Data Analytics"),
      sec("94-704", "A", "HBH 1002", MW9, 1, 2, "Data Analytics (cross-listed)"),
      sec("95-703", "A", "HBH 2008", [{ days: "TR", start: 540, end: 620 }], 2, 0, "Database Management"),
      sec("95-703", "B", "HBH 2009", [{ days: "TR", start: 780, end: 860 }], 40, 0, "Database Management"),
      sec("95-703", "C", "HBH 2010", [{ days: "F", start: 540, end: 620 }], 5, 0, "Database Management"),
      ...(policy ? [sec("90-713", "A", "HBH 1005", at1230("MW"), 50, 0, "Statistics A"), sec("90-714", "A", "HBH 1006", at1230("TR"), 60, 0, "Statistics B")] : []),
    ],
    students: [...students, ...extra],
    programs: [{ name: "BIDA", coreCourses: ["94-804", "95-703", ...(policy ? ["90-713", "90-714"] : [])], coreUnitTarget: 24, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
    exemptions: {},
    placements: {},
    placementGroups: policy ? [{ id: "stats_choice", courses: ["90-713", "90-714"], programs: ["BIDA"] }] : [],
    softConstraints: [],
  };
}

export function sharedRoomAssignments({ policy = false } = {}) {
  return [
    ...Array.from({ length: 30 }, (_, i) => [tid(i + 1), "94-804", "94-804 A", false]),
    [tid(1), "95-703", "95-703 A", false],
    [tid(2), "95-703", "95-703 A", false],
    [tid(4), "95-703", "95-703 B", false],
    ...(policy ? POLICY_IDS.map((id) => [id, "90-713", "90-713 A", false]) : []),
  ];
}

export function sharedRoomUnplaced() {
  return [[tid(3), "95-703", "no seat"]];
}

/** A student only the newer upload has (sharedRoomDataset({ extra: [NEWER] })). */
export const NEWER = { andrewId: "test0099", program: "BIDA", name: "Test Student 099" };

const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));

/**
 * After advisor-fixture.seedWorld: terms/t1 ("Fall 2027", head run r1 #1 on ds1, version v1) holds this dataset and
 * schedule instead of the advisor fixture's, with `summary` as the stored summary. `latest`: a newer upload ds2 (with
 * NEWER) becomes the term's latest dataset while r1 stays on ds1; `derived`: r1 is built on a dataset derived from ds2
 * (ds1d, baseDatasetId ds2), so the run already holds the newest upload's students. `policy` (round 8.2): the run's
 * dataset and v1 also hold the 90-713 / 90-714 pair (only the run's: the newer uploads stay without it).
 */
export function seedSharedRoomTerm(env, { summary, latest = false, derived = false, policy = false } = {}) {
  const ds1 = env.db.read("terms/t1/datasets/ds1");
  env.seed("terms/t1/datasets/ds1", { ...ds1, blob: gz(sharedRoomDataset({ policy })) });
  const v1 = env.db.read("terms/t1/runs/r1/versions/v1");
  env.seed("terms/t1/runs/r1/versions/v1", { ...v1, ...(summary ? { summary } : {}), assignments: gz(sharedRoomAssignments({ policy })), unplaced: gz(sharedRoomUnplaced()) });
  if (summary) env.seed("terms/t1/runs/r1", { ...env.db.read("terms/t1/runs/r1"), summary });
  const t1 = env.db.read("terms/t1");
  env.seed("terms/t1", { ...t1, programs: sharedRoomDataset({ policy }).programs });
  if (latest || derived) {
    env.seed("terms/t1/datasets/ds2", { ...ds1, blob: gz(sharedRoomDataset({ extra: [NEWER] })) });
    env.seed("terms/t1", { ...env.db.read("terms/t1"), latestDatasetId: "ds2" });
  }
  if (derived) {
    env.seed("terms/t1/datasets/ds1d", { ...ds1, blob: gz(sharedRoomDataset()), derived: true, baseDatasetId: "ds2" });
    env.seed("terms/t1/runs/r1", { ...env.db.read("terms/t1/runs/r1"), datasetId: "ds1d" });
  }
}

/** A stored past year ("Fall 2025", t3, final) with the same dataset and schedule, after seedWorld + seedPastTerm. */
export function seedSharedRoomPast(env) {
  env.seed("terms/t3/datasets/ds3", { ...env.db.read("terms/t3/datasets/ds3"), blob: gz(sharedRoomDataset()) });
  env.seed("terms/t3/runs/r3/versions/v3", { ...env.db.read("terms/t3/runs/r3/versions/v3"), assignments: gz(sharedRoomAssignments()), unplaced: gz(sharedRoomUnplaced()) });
}
