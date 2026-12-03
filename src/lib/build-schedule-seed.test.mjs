// node --test src/lib/build-schedule-seed.test.mjs: a first build keeps the Master sheet's section letters as locked
// placements (round 8, F03); a rebuild never re-seeds. 2026-11-05 (the Builder's decision 1): two kept letters of one
// student that meet at once Monday to Thursday are never both locked: one side is left to the scheduler, and one the
// scheduler cannot place is in needs attention with the clash and the real alternates named, never a locked clash.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import "./ts-resolve.mjs";

const {
  keptLockedCount,
  keptToastTail,
  lockedStart,
  markReleasedUnplaced,
  NEWER_DATASET_NOTE,
  NOT_TRIED,
  NEWER_DATASET_PREFIX,
  NEWER_DATASET_UNSEEDED_NOTE,
  releasedWarnings,
  releaseHeadLocks,
  releaseLockedClashes,
  releasePatterns,
  seedForAttempt,
  seedFromMaster,
  seedWarnings,
} = await import("./build-schedule-seed.ts");
const { applyChoices, FILL_BY_SEATS } = await import("./choices.ts");

const program = (name, coreCourses) => ({ name, coreCourses, coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" });
const dataset = {
  students: [
    { andrewId: "x00000001", program: "MISM" },
    { andrewId: "x00000002", program: "MISM" },
  ],
  sections: [
    { course: "95-703", section: "A" },
    { course: "95-703", section: "B" },
    { course: "95-712", section: "A" },
  ],
  programs: [program("MISM", ["95-703", "95-712"])],
  exemptions: {},
};
const rows = [
  ["x00000001", "95-703", "95-703 A"],
  ["x00000001", "95-703", "95-703 B"], // a second cell for the same student and course: the first wins
  ["x00000002", "95-703", "95-703 B"],
  ["x00000002", "95-712", "95-712 Z"], // not on the courses tab
  ["x00000009", "95-703", "95-703 A"], // not in this dataset
];

describe("seedFromMaster", () => {
  test("keeps rows of students in the dataset whose section is on the courses tab, locked, and counts the rest", () => {
    const seeded = seedFromMaster({ rows }, null, dataset);
    assert.deepEqual(seeded.assignments, [
      ["x00000001", "95-703", "95-703 A", true],
      ["x00000002", "95-703", "95-703 B", true],
    ]);
    assert.equal(seeded.kept, 2);
    assert.equal(seeded.unknown, 1);
    assert.equal(seeded.notInDataset, 1);
    assert.deepEqual(seeded.released, []);
  });
  test("a section key of another course counts as unknown", () => {
    const seeded = seedFromMaster({ rows: [["x00000001", "95-712", "95-703 A"]] }, null, dataset);
    assert.equal(seeded.kept, 0);
    assert.equal(seeded.unknown, 1);
  });
  test("never seeds a rebuild (a head run exists) or an empty sheet", () => {
    assert.equal(seedFromMaster({ rows }, { assignments: [] }, dataset), null);
    assert.equal(seedFromMaster({ rows: [] }, null, dataset), null);
    assert.equal(seedFromMaster(null, null, dataset), null);
    assert.equal(seedFromMaster(undefined, null, dataset), null);
  });
  test("leaves out a course the student is exempt from, and counts it", () => {
    const ds = { ...dataset, exemptions: { x00000001: ["95-703"] } };
    const seeded = seedFromMaster({ rows: [["x00000001", "95-703", "95-703 A"], ["x00000001", "95-712", "95-712 A"]] }, null, ds);
    assert.deepEqual(seeded.assignments, [["x00000001", "95-712", "95-712 A", true]]);
    assert.equal(seeded.kept, 1);
    assert.equal(seeded.notNeeded, 1);
  });
  test("leaves out the option a course choice did not pick, checked on the dataset with the picks applied", () => {
    const ds = {
      students: [{ andrewId: "x00000001", program: "MSPPM" }],
      sections: [
        { course: "93-861", section: "A" },
        { course: "93-862", section: "A" },
        { course: "95-712", section: "A" },
      ],
      programs: [program("MSPPM", ["93-861", "93-862", "95-712"])],
      exemptions: {},
    };
    const item = { id: "MSPPM|93-861+93-862", program: "MSPPM", courses: ["93-861", "93-862"], options: [], sources: [] };
    const decision = (pick) => ({ itemId: item.id, program: "MSPPM", courses: item.courses, pick, decidedBy: "you", decidedAt: "", scope: "item", override: true });
    const rowsFor = [
      ["x00000001", "93-861", "93-861 A"],
      ["x00000001", "93-862", "93-862 A"],
      ["x00000001", "95-712", "95-712 A"],
    ];
    const picked = seedFromMaster({ rows: rowsFor }, null, applyChoices(ds, [item], [decision("93-862")]));
    assert.deepEqual(picked.assignments.map((a) => a[1]), ["93-862", "95-712"]);
    assert.equal(picked.notNeeded, 1);
    // "either: fill by seats" needs one of them: the first row is kept, the second left out
    const either = seedFromMaster({ rows: rowsFor }, null, applyChoices(ds, [item], [decision(FILL_BY_SEATS)]));
    assert.deepEqual(either.assignments.map((a) => a[1]), ["93-861", "95-712"]);
    assert.equal(either.notNeeded, 1);
    // no pick recorded: the office's letters are its placements and stay
    assert.equal(seedFromMaster({ rows: rowsFor }, null, ds).kept, 3);
  });
  test("review (2026-11-21): a first-only student keeps one Master letter of the cell's other courses, never the exempt one", () => {
    // MSPPM's Statistics (90-707; 90-711; 90-777) answered "Just the named course"; x00000001 is exempt from 90-707 and
    // the Master has letters 90-711 A, then 90-777 A1 and 90-707 A: the office placed them in 90-711, which stays
    // locked; the second letter of the cell and the letter of the exempt course are left out (one course per cell)
    const ds = {
      students: [{ andrewId: "x00000001", program: "MSPPM" }],
      sections: ["90-707 A", "90-711 A", "90-777 A1", "95-712 A"].map((k) => ({ course: k.split(" ")[0], section: k.split(" ")[1] })),
      programs: [program("MSPPM", ["90-707", "90-711", "90-777", "95-712"])],
      exemptions: { x00000001: ["90-707"] },
      placements: { x00000001: { "course_90-707": "EXEMPT" } },
      placementGroups: [{ id: "stats", courses: ["90-707", "90-711", "90-777"], programs: ["MSPPM"] }],
      exemptRules: { "MSPPM|90-707;90-711;90-777": "first_only" },
    };
    const letters = [["x00000001", "90-711", "90-711 A"], ["x00000001", "90-777", "90-777 A1"], ["x00000001", "90-707", "90-707 A"], ["x00000001", "95-712", "95-712 A"]];
    const seeded = seedFromMaster({ rows: letters }, null, ds);
    assert.deepEqual(seeded.assignments, [["x00000001", "90-711", "90-711 A", true], ["x00000001", "95-712", "95-712 A", true]]);
    assert.equal(seeded.notNeeded, 2);
    // under "All of them" the cell is waived: no letter of it is kept
    const whole = seedFromMaster({ rows: letters }, null, { ...ds, exemptRules: { "MSPPM|90-707;90-711;90-777": "whole" } });
    assert.deepEqual(whole.assignments.map((a) => a[1]), ["95-712"]);
  });
  test("leaves out a course whose exam placement is EXEMPT or another option", () => {
    const ds = {
      students: [
        { andrewId: "x00000001", program: "MSPPM" },
        { andrewId: "x00000002", program: "MSPPM" },
      ],
      sections: [
        { course: "90-707", section: "A" },
        { course: "90-711", section: "A" },
      ],
      programs: [program("MSPPM", ["90-707", "90-711", "90-777"])],
      exemptions: {},
      // this term's stats group (2026-11-05: groups come from the files, never a built-in list)
      placementGroups: [{ id: "ppm_stats", courses: ["90-707", "90-711", "90-777"], programs: ["MSPPM"] }],
      placements: { x00000001: { ppm_stats: "EXEMPT" }, x00000002: { ppm_stats: "90-711" } },
    };
    const seeded = seedFromMaster(
      { rows: [["x00000001", "90-707", "90-707 A"], ["x00000002", "90-707", "90-707 A"], ["x00000002", "90-711", "90-711 A"]] },
      null,
      ds,
    );
    assert.deepEqual(seeded.assignments, [["x00000002", "90-711", "90-711 A", true]]);
    assert.equal(seeded.notNeeded, 2);
  });
});

describe("kept letters that clash (the Builder's decision 1, 2026-11-05): never both locked, never a Save anyway", () => {
  const W = { days: "W", start: 930, end: 1010 }; // a weekday: a Friday overlap is permitted (2026-11-05)
  const ds = {
    students: [{ andrewId: "x00000001", program: "MISM" }, { andrewId: "x00000002", program: "MISM" }],
    sections: [
      { course: "A", section: "1", title: "", units: 12, mini: "F", meetings: [W], capacity: 0, enrolled: 0 },
      { course: "A", section: "2", title: "", units: 12, mini: "F", meetings: [{ days: "M", start: 600, end: 680 }], capacity: 0, enrolled: 0 },
      { course: "B", section: "1", title: "", units: 12, mini: "F", meetings: [W], capacity: 0, enrolled: 0 },
    ],
    programs: [program("MISM", ["A", "B"])],
    exemptions: {},
  };
  const OVERLAP = "both meet W 3:30 PM–4:50 PM";
  test("the side whose course has more sections is unlocked and left to the scheduler, with its alternates; the other stays locked", () => {
    const seeded = seedFromMaster({ rows: [["x00000001", "A", "A 1"], ["x00000001", "B", "B 1"], ["x00000002", "A", "A 2"]] }, null, ds);
    assert.deepEqual(seeded.assignments, [["x00000001", "A", "A 1", false], ["x00000001", "B", "B 1", true], ["x00000002", "A", "A 2", true]]);
    assert.equal(seeded.kept, 2, "the released row is no longer a kept one");
    assert.deepEqual(seeded.released, [
      {
        andrewId: "x00000001",
        course: "A",
        from: "A 1",
        clashWith: "B 1",
        overlap: OVERLAP,
        fits: true,
        alternates: "Sections of A that fit this student's week: 1 → 2 (W → M, different time).",
      },
    ]);
  });
  test("no clash: nothing released", () => {
    const seeded = seedFromMaster({ rows: [["x00000001", "A", "A 2"], ["x00000001", "B", "B 1"]] }, null, ds);
    assert.equal(seeded.kept, 2);
    assert.deepEqual(seeded.released, []);
  });
  test("only the other side has a section that fits: that side moves instead of sideToMove's pick", () => {
    // B gains a second section that fits, A keeps one: A 1 is the easier course to move by count, but only B can fit
    const bFits = { ...ds, sections: [ds.sections[0], ds.sections[2], { ...ds.sections[1], course: "B", section: "2" }] };
    const seeded = seedFromMaster({ rows: [["x00000001", "A", "A 1"], ["x00000001", "B", "B 1"]] }, null, bFits);
    assert.deepEqual(seeded.assignments, [["x00000001", "A", "A 1", true], ["x00000001", "B", "B 1", false]]);
    assert.equal(seeded.released[0].course, "B");
    assert.equal(seeded.released[0].fits, true);
  });
  test("2026-11-20: a Z section is no place to go, so it counts neither in the section count nor in fits (the engine's clashing_locks_to_release)", () => {
    // A has 1 and Z1 (Z1 meets Monday, clear of B 1); B has 1 and 2, both on Wednesday at the clash time. Counting Z1,
    // the two tied, B (the later key) was picked and then A released because only Z1 "fit". Without it B has more
    // sections and neither side has a real section that fits, so B is released. tests/test_locked_clashes.py pins the
    // same pair on the engine.
    const MM = { days: "M", start: 600, end: 680 };
    const zds = {
      ...ds,
      sections: [
        ds.sections[0],
        { course: "A", section: "Z1", title: "", units: 12, mini: "F", meetings: [MM], capacity: 0, enrolled: 0 },
        ds.sections[2],
        { ...ds.sections[2], section: "2" },
      ],
    };
    const seeded = seedFromMaster({ rows: [["x00000001", "A", "A 1"], ["x00000001", "B", "B 1"]] }, null, zds);
    assert.deepEqual(seeded.assignments, [["x00000001", "A", "A 1", true], ["x00000001", "B", "B 1", false]]);
    assert.equal(seeded.released[0].course, "B");
    assert.equal(seeded.released[0].fits, false, "B 2 meets at the same time, and Z1 is never offered");
  });
  test("PR #131 review: only the students the engine places are released; an out-of-scope student's clashing pair stays locked", () => {
    const head = [["x00000001", "A", "A 1", true], ["x00000001", "B", "B 1", true], ["x00000002", "A", "A 2", true]];
    // x00000001's program is not in the build: the engine keeps their rows as they are, so nothing of theirs is released
    const outside = releaseLockedClashes(head, ds, new Set(["x00000002"]));
    assert.deepEqual(outside, { assignments: head, released: [] });
    assert.deepEqual(releaseHeadLocks({ assignments: head }, ds, true, new Set(["x00000002"])), outside);
    assert.deepEqual(seedFromMaster({ rows: head.map((r) => r.slice(0, 3)) }, null, ds, new Set(["x00000002"])).released, []);
    // in scope (or no scope given): one side is released as before
    assert.equal(releaseLockedClashes(head, ds, new Set(["x00000001"])).released.length, 1);
    assert.equal(releaseLockedClashes(head, ds, null).released.length, 1);
    assert.equal(releaseLockedClashes(head, ds).released.length, 1);
  });

  test("both courses have one section: the later key is still released (fits: false), the other stays locked; no locked clash", () => {
    const one = { ...ds, sections: ds.sections.filter((s) => s.section !== "2" || s.course !== "A") };
    const seeded = seedFromMaster({ rows: [["x00000001", "A", "A 1"], ["x00000001", "B", "B 1"]] }, null, one);
    assert.deepEqual(seeded.assignments, [["x00000001", "A", "A 1", true], ["x00000001", "B", "B 1", false]]);
    assert.equal(seeded.kept, 1);
    assert.deepEqual(seeded.released, [
      {
        andrewId: "x00000001",
        course: "B",
        from: "B 1",
        clashWith: "A 1",
        overlap: OVERLAP,
        fits: false,
        alternates: "No other section of B fits this student's week; move one of the clashing courses instead.",
      },
    ]);
  });
  test("the only other section clashes too: released all the same, and the alternates say none fits", () => {
    const also = { ...ds, sections: ds.sections.map((s) => (s.course === "A" && s.section === "2" ? { ...s, meetings: [W] } : s)) };
    const seeded = seedFromMaster({ rows: [["x00000001", "A", "A 1"], ["x00000001", "B", "B 1"]] }, null, also);
    assert.equal(seeded.kept, 1);
    assert.equal(seeded.released.length, 1);
    assert.equal(seeded.released[0].from, "A 1");
    assert.equal(seeded.released[0].fits, false);
    assert.equal(seeded.released[0].alternates, "No other section of A fits this student's week; move one of the clashing courses instead.");
    assert.ok(!seeded.assignments.some((r) => r[2] === "A 1" && r[3]), "no locked clash is left for the engine");
  });
  test("releaseLockedClashes on a head's rows: locked pairs only, unlocked rows never count, the input is not changed", () => {
    const head = [
      ["x00000001", "A", "A 1", true],
      ["x00000001", "B", "B 1", true],
      ["x00000002", "A", "A 1", false], // an unlocked row the engine re-places anyway
      ["x00000002", "B", "B 1", true],
    ];
    const { assignments, released } = releaseLockedClashes(head, ds);
    assert.deepEqual(assignments, [
      ["x00000001", "A", "A 1", false],
      ["x00000001", "B", "B 1", true],
      ["x00000002", "A", "A 1", false],
      ["x00000002", "B", "B 1", true],
    ]);
    assert.deepEqual(released.map((r) => [r.andrewId, r.from, r.clashWith]), [["x00000001", "A 1", "B 1"]]);
    assert.equal(head[0][3], true, "the caller's rows stay as they were");
    assert.deepEqual(releaseLockedClashes([], ds), { assignments: [], released: [] });
    // releaseHeadLocks: what a rebuild starts from (buildAndSaveRun and the Run page share it)
    assert.deepEqual(releaseHeadLocks({ assignments: head }, ds, true), releaseLockedClashes(head, ds));
    assert.deepEqual(releaseHeadLocks({ assignments: head }, ds, false), { assignments: head, released: [] }, "locks ignored: the rows as they are, nothing released");
    assert.deepEqual(releaseHeadLocks(null, ds, true), { assignments: [], released: [] });
    assert.deepEqual(releaseHeadLocks(undefined, ds, false), { assignments: [], released: [] });
  });
  test("every case at once on one head: the sides released, the fits flags and the alternates lines (with seats), in the pairs' order", () => {
    // 2026-11-05: pins the rule's whole output on a small schedule, so a faster pass (one seat count for the whole pass,
    // the student's locked rows indexed) must give the same answer as the row-by-row one did
    const at = (days) => ({ days, start: 600, end: 680 });
    const sec = (course, section, meetings, capacity = 0) => ({ course, section, title: "", units: 12, mini: "F", meetings, capacity, enrolled: 0 });
    const many = {
      sections: [
        sec("A", "1", [W]),
        sec("A", "2", [at("M")], 1), // one seat, held by s3
        sec("A", "3", [at("T")]),
        sec("B", "1", [W]),
        sec("B", "2", [at("R")]),
        sec("C", "1", [W]),
        sec("D", "1", [at("M")]), // blocks A 2
        sec("F", "1", [at("R")]), // blocks B 2
        sec("G", "1", [at("T")]), // blocks A 3
      ],
    };
    const head = [
      ["s1", "A", "A 1", true], ["s1", "B", "B 1", true], ["s1", "C", "C 1", false], // the unlocked C 1 never counts
      ["s2", "A", "A 1", true], ["s2", "B", "B 1", true], ["s2", "C", "C 1", true], ["s2", "D", "D 1", true], // three at once
      ["s3", "A", "A 2", true],
      ["s4", "B", "B 1", true], ["s4", "C", "C 1", true], ["s4", "F", "F 1", true], // neither side fits
      ["s5", "A", "A 1", true], ["s5", "B", "B 1", true], ["s5", "D", "D 1", true], ["s5", "G", "G 1", true], // only B fits
    ];
    const { assignments, released } = releaseLockedClashes(head, many);
    assert.deepEqual(assignments, head.map(([aid, course, key, locked]) => [aid, course, key, locked && !released.some((r) => r.andrewId === aid && r.from === key)]));
    const A3 = "Sections of A that fit this student's week: 1 → 3 (W → T, different time)";
    const B2 = "Sections of B that fit this student's week: 1 → 2 (W → R, different time).";
    assert.deepEqual(released, [
      // s1: A is the easier course to move (three sections); the seat count shows A 2 full, so A 3 is named first
      { andrewId: "s1", course: "A", from: "A 1", clashWith: "B 1", overlap: OVERLAP, fits: true, alternates: `${A3}, 1 → 2 (W → M, different time; full, 1 / 1).` },
      // s2: releasing A 1 settles (A 1, B 1) and (A 1, C 1); (B 1, C 1) is its own pair; D 1 blocks A 2
      { andrewId: "s2", course: "A", from: "A 1", clashWith: "B 1", overlap: OVERLAP, fits: true, alternates: `${A3}.` },
      { andrewId: "s2", course: "B", from: "B 1", clashWith: "C 1", overlap: OVERLAP, fits: true, alternates: B2 },
      // s4: F 1 blocks B 2 and C has one section: B 1 (the side to move) is released all the same
      { andrewId: "s4", course: "B", from: "B 1", clashWith: "C 1", overlap: OVERLAP, fits: false, alternates: "No other section of B fits this student's week; move one of the clashing courses instead." },
      // s5: D 1 and G 1 block both other sections of A, so the B side moves instead
      { andrewId: "s5", course: "B", from: "B 1", clashWith: "A 1", overlap: OVERLAP, fits: true, alternates: B2 },
    ]);
  });
  test("markReleasedUnplaced: a released row the engine left unplaced stays unplaced, with the clash and the alternates in its reason", () => {
    const seeded = seedFromMaster({ rows: [["x00000001", "A", "A 1"], ["x00000001", "B", "B 1"]] }, null, ds);
    assert.equal(seeded.released.length, 1);
    const result = {
      assignments: [["x00000001", "B", "B 1", true]],
      unplaced: [["x00000002", "A", "no seat"], ["x00000001", "A", "none of the 2 sections fit"]],
    };
    const back = markReleasedUnplaced(seeded.released, result, ds);
    // the row as it came back: fits and alternates are its needs-attention line's own, read against the rows the engine
    // placed (the student holds no A row now, so A 2 is named by its times, not as "1 → 2")
    assert.deepEqual(back, [{ ...seeded.released[0], fits: true, alternates: "Sections of A that fit this student's week: 2 (M 10:00AM-11:20AM)." }]);
    assert.deepEqual(result.assignments, [["x00000001", "B", "B 1", true]], "nothing is put back as a locked clash");
    assert.deepEqual(result.unplaced, [
      ["x00000002", "A", "no seat"],
      ["x00000001", "A", "A 1 from the Master sheet clashed with B 1 (both meet W 3:30 PM–4:50 PM) and was not kept; none of the 2 sections fit. Sections of A that fit this student's week: 2 (M 10:00AM-11:20AM)."],
    ]);
    // a head's lock says so; a released row the engine did place is not touched
    const placed = { assignments: [["x00000001", "A", "A 2", false], ["x00000001", "B", "B 1", true]], unplaced: [] };
    assert.deepEqual(markReleasedUnplaced(seeded.released, placed, ds, "head"), []);
    const headResult = { assignments: [], unplaced: [["x00000001", "A", "none fit"]] };
    markReleasedUnplaced(seeded.released, headResult, ds, "head");
    assert.match(headResult.unplaced[0][2], /^the locked A 1 clashed with B 1 \(both meet W 3:30 PM–4:50 PM\) and was not kept; none fit\. /);
  });
  test("PR #131 review (Codex): a released row the time limit left keeps the engine's stopped reason at the start, so the final gate still counts it", async () => {
    const { STOPPED_PREFIX, stoppedRows, finalRefusal } = await import("./final-check.ts");
    const seeded = seedFromMaster({ rows: [["x00000001", "A", "A 1"], ["x00000001", "B", "B 1"]] }, null, ds);
    const result = { assignments: [["x00000001", "B", "B 1", true]], unplaced: [["x00000001", "A", STOPPED_PREFIX]] };
    assert.equal(stoppedRows(result.unplaced), 1);
    assert.deepEqual(markReleasedUnplaced(seeded.released, result, ds), [{ ...seeded.released[0], alternates: "Sections of A that fit this student's week: 2 (M 10:00AM-11:20AM)." }]);
    const reason = result.unplaced[0][2];
    assert.ok(reason.startsWith(STOPPED_PREFIX), `the machine-readable prefix stays first: ${reason}`);
    assert.equal(stoppedRows(result.unplaced), 1, "the Exports gate and store.patchRun (finalCheck) still count it as stopped");
    assert.match(finalRefusal({ conflicts: 0, missing: 0, missingExamples: [], unplaced: 1, stopped: stoppedRows(result.unplaced) }), /stopped before placing/);
    // the clash and the alternates are still named, after the prefix
    assert.equal(
      reason,
      `${STOPPED_PREFIX}; A 1 from the Master sheet clashed with B 1 (both meet W 3:30 PM–4:50 PM) and was not kept. Sections of A that fit this student's week: 2 (M 10:00AM-11:20AM).`,
    );
    // a head's lock, the same way
    const headResult = { assignments: [], unplaced: [["x00000001", "A", STOPPED_PREFIX]] };
    markReleasedUnplaced(seeded.released, headResult, ds, "head");
    assert.match(headResult.unplaced[0][2], /^not placed: the build stopped at the time limit; the locked A 1 clashed with B 1 /);
  });
  test("review of #170: a released row that came back as \"requirement not met\" gets the clash in front and nothing after it: no section, no advice, and the warning does not count it as a row with the sections named", () => {
    // the build's last step lists a requirement left with no course and no row (scheduler/engine.py _list_unmet). Its
    // reason states facts only. The alternates line reads the week and the sections' times, so here it named a
    // section Review refuses as a second course of another requirement (src/lib/unmet-requirement.test.mjs runs the
    // case through the engine and the move op)
    const UNMET = "requirement not met: this student still needs A or C, and the build added no course for it. A is an alternative to D, which the student already takes, so it would be a second course of one requirement.";
    const CLASH = "clashed with B 1 (both meet W 3:30 PM–4:50 PM) and was not kept";
    const NOT_FACTS = /Sections of|fit this student's week|move one of the clashing courses|No other section|in Review/;
    const letters = { rows: [["x00000001", "A", "A 1"], ["x00000001", "B", "B 1"], ["x00000002", "A", "A 1"], ["x00000002", "B", "B 1"]] };
    const seeded = seedFromMaster(letters, null, ds);
    assert.deepEqual(seeded.released.map((r) => [r.andrewId, r.from, r.fits]), [["x00000001", "A 1", true], ["x00000002", "A 1", true]]);
    // x00000001 came back as "requirement not met", x00000002 with a seat reason. A 2 fits the week of both
    const result = {
      assignments: [["x00000001", "B", "B 1", true], ["x00000002", "B", "B 1", true]],
      unplaced: [["x00000001", "A", UNMET], ["x00000002", "A", "none of the 2 sections fit"]],
    };
    const back = markReleasedUnplaced(seeded.released, result, ds);
    assert.deepEqual(result.unplaced, [
      ["x00000001", "A", `A 1 from the Master sheet ${CLASH}; ${UNMET}`],
      ["x00000002", "A", `A 1 from the Master sheet ${CLASH}; none of the 2 sections fit. Sections of A that fit this student's week: 2 (M 10:00AM-11:20AM).`],
    ]);
    assert.doesNotMatch(result.unplaced[0][2], NOT_FACTS);
    assert.ok(result.unplaced[0][2].endsWith(UNMET), "the engine's words are the end of the row");
    // every released row that came back unplaced is returned except the "requirement not met" one, so the run's
    // warning counts 1, not 2
    assert.deepEqual(back, [{ ...seeded.released[1], alternates: "Sections of A that fit this student's week: 2 (M 10:00AM-11:20AM)." }]);
    assert.equal(seedWarnings({ ...seeded, kept: 2 }, seeded.released, back).at(-1), "1 released placement could not be placed in another section and is in needs attention, with the sections that fit named");
    // alone: no line says sections are named, since none is
    const only = { assignments: [["x00000001", "B", "B 1", true]], unplaced: [["x00000001", "A", UNMET]] };
    const none = markReleasedUnplaced(seeded.released.slice(0, 1), only, ds);
    assert.deepEqual(none, []);
    assert.deepEqual(seedWarnings({ ...seeded, kept: 1 }, seeded.released.slice(0, 1), none).slice(1), [
      "1 student: A 1 was left to the scheduler instead of locked because it clashed with B 1 (both meet W 3:30 PM–4:50 PM)",
    ]);
    // no section of A fits: the other alternates line is advice ("move one of the clashing courses instead"), left out too
    const also = { ...ds, sections: ds.sections.map((sec) => (sec.course === "A" && sec.section === "2" ? { ...sec, meetings: [W] } : sec)) };
    const tight = seedFromMaster({ rows: letters.rows.slice(0, 2) }, null, also);
    assert.equal(tight.released[0].alternates, "No other section of A fits this student's week; move one of the clashing courses instead.");
    const tightResult = { assignments: [["x00000001", "B", "B 1", true]], unplaced: [["x00000001", "A", UNMET]] };
    assert.deepEqual(markReleasedUnplaced(tight.released, tightResult, also), []);
    assert.equal(tightResult.unplaced[0][2], `A 1 from the Master sheet ${CLASH}; ${UNMET}`);
    // what the warning counts is every released row that came back unplaced except the "requirement not met" ones:
    // the same row with an ordinary reason is returned and counted. Its line says no other section fits, and so does
    // the warning (2026-11-22, review of #170: it said "with the sections that fit named" of such a row). Round 8
    // (review, 2026-11-23): the line states that fact only; its "move one of the clashing courses instead" named no
    // move, and Review could refuse the one a person tried (advisor-scope.ts fitLine)
    const tightSeat = { assignments: [["x00000001", "B", "B 1", true]], unplaced: [["x00000001", "A", "none of the 2 sections fit"]] };
    const tightBack = markReleasedUnplaced(tight.released, tightSeat, also);
    assert.deepEqual(tightBack, [{ ...tight.released[0], alternates: "No other section of A fits this student's week." }]);
    assert.equal(tightSeat.unplaced[0][2], `A 1 from the Master sheet ${CLASH}; none of the 2 sections fit. No other section of A fits this student's week.`);
    assert.equal(seedWarnings({ ...tight, kept: 1 }, tight.released, tightBack).at(-1), "1 released placement could not be placed in another section and is in needs attention, with no other section that fits the student's week");
    assert.doesNotMatch(seedWarnings({ ...tight, kept: 1 }, tight.released, tightBack).join("\n"), /sections that fit named/);
    // a head's lock, the same way
    const headResult = { assignments: [], unplaced: [["x00000001", "A", UNMET]] };
    assert.deepEqual(markReleasedUnplaced(seeded.released.slice(0, 1), headResult, ds, "head"), []);
    assert.equal(headResult.unplaced[0][2], `the locked A 1 ${CLASH}; ${UNMET}`);
  });
  test("round 8 (review, 2026-11-23): a released row of a course Review refuses the student gets the clash in front and nothing after it", () => {
    // x00000001 holds D 1, locked, an alternative to A in the files (the cell D or A), so the engine leaves the released
    // A with a held row, and Review refuses every section of A as a second course of one requirement. A 2 fits the week,
    // and the row went on with "Sections of A that fit this student's week: 2 (...)": a section Review refuses
    const D1 = { course: "D", section: "1", title: "", units: 12, mini: "F", meetings: [{ days: "T", start: 600, end: 680 }], capacity: 0, enrolled: 0 };
    const withD = { ...ds, sections: [...ds.sections, D1], programs: [program("MISM", ["A", "B", "D"])], placementGroups: [{ id: "g", courses: ["D", "A"], programs: [] }] };
    const seeded = seedFromMaster({ rows: [["x00000001", "A", "A 1"], ["x00000001", "B", "B 1"]] }, null, withD);
    assert.deepEqual(seeded.released.map((r) => [r.andrewId, r.from, r.clashWith, r.fits]), [["x00000001", "A 1", "B 1", true]]);
    const HELD = "already has an alternative: D 1, an alternative to A in the files, is already placed (locked), so A was not added: a student takes one of them.";
    const result = { assignments: [["x00000001", "B", "B 1", true], ["x00000001", "D", "D 1", true]], unplaced: [["x00000001", "A", HELD]] };
    assert.deepEqual(markReleasedUnplaced(seeded.released, result, withD), [], "no row named a section, so the warning counts none");
    assert.deepEqual(result.unplaced, [["x00000001", "A", `A 1 from the Master sheet clashed with B 1 (${OVERLAP}) and was not kept; ${HELD}`]]);
    // the same row once the student holds no alternative to A: the sentence names A 2, which Review takes
    const free = { assignments: [["x00000001", "B", "B 1", true]], unplaced: [["x00000001", "A", "none of the 2 sections fit"]] };
    assert.deepEqual(markReleasedUnplaced(seeded.released, free, withD).map((r) => r.alternates), ["Sections of A that fit this student's week: 2 (M 10:00AM-11:20AM)."]);
  });
  test("round 8 (review, 2026-11-23): the engine gets the released rows still locked, so it releases them itself and asks for each as a request of its own course", () => {
    // sent unlocked, a released row was an ordinary unlocked row to the engine, which asks only for what the files
    // require: an office-locked elective released for a clash was neither placed nor listed (unmet-requirement.test.mjs
    // runs it through the engine)
    const head = { assignments: [["x00000001", "A", "A 1", true], ["x00000001", "B", "B 1", true], ["x00000002", "A", "A 2", false]], unplaced: [], version: { id: "v1", number: 1 } };
    const rebuild = lockedStart({ seed: null, head, keepLocks: true, dataset: ds, programs: [] });
    assert.deepEqual(rebuild.released.map((r) => [r.andrewId, r.course, r.from, r.clashWith]), [["x00000001", "A", "A 1", "B 1"]]);
    assert.equal(rebuild.source, "head");
    assert.deepEqual(rebuild.assignments, head.assignments, "every row as the head has it, the released one still locked");
    const first = lockedStart({ seed: { rows: [["x00000001", "A", "A 1"], ["x00000001", "B", "B 1"]] }, head: null, keepLocks: true, dataset: ds, programs: [] });
    assert.deepEqual(first.released.map((r) => [r.andrewId, r.from]), [["x00000001", "A 1"]]);
    assert.deepEqual(first.assignments, [["x00000001", "A", "A 1", true], ["x00000001", "B", "B 1", true]]);
    assert.equal(first.seeded.kept, 1, "the seed's count still leaves the released letter out of the kept ones");
    // ignored locks release nothing, and rows are sent as the head has them
    assert.deepEqual(lockedStart({ seed: null, head, keepLocks: false, dataset: ds, programs: [] }).assignments, head.assignments);
  });
  test("2026-11-22 (review of #170): the needs-attention count reads each row's own line, written after the engine placed the rest, not the release's guess", () => {
    // both students held A 1 and B 1, which clash; A 1 is released and A 2 fits around B 1, so the release says it fits
    // for both. The engine then gave x00000002 C 1, which meets when A 2 does, and x00000001 C 2: x00000002's row says
    // that no other section of A fits, and the warning counts it apart from x00000001's, which names A 2
    const C = (section, meetings) => ({ course: "C", section, title: "", units: 12, mini: "F", meetings, capacity: 0, enrolled: 0 });
    const withC = { ...ds, sections: [...ds.sections, C("1", [{ days: "M", start: 600, end: 680 }]), C("2", [{ days: "T", start: 600, end: 680 }])], programs: [program("MISM", ["A", "B", "C"])] };
    const letters = [["x00000001", "A", "A 1"], ["x00000001", "B", "B 1"], ["x00000002", "A", "A 1"], ["x00000002", "B", "B 1"]];
    const seeded = seedFromMaster({ rows: letters }, null, withC);
    assert.deepEqual(seeded.released.map((r) => [r.andrewId, r.from, r.fits]), [["x00000001", "A 1", true], ["x00000002", "A 1", true]]);
    const result = {
      assignments: [["x00000001", "B", "B 1", true], ["x00000001", "C", "C 2", false], ["x00000002", "B", "B 1", true], ["x00000002", "C", "C 1", false]],
      unplaced: [["x00000001", "A", "no seat"], ["x00000002", "A", "no seat"]],
    };
    const back = markReleasedUnplaced(seeded.released, result, withC);
    const NAMES_A2 = "Sections of A that fit this student's week: 2 (M 10:00AM-11:20AM).";
    const NONE_OF_A = "No other section of A fits this student's week."; // round 8: the fact only (fitLine)
    assert.deepEqual(back.map((r) => [r.andrewId, r.fits, r.alternates]), [["x00000001", true, NAMES_A2], ["x00000002", false, NONE_OF_A]]);
    assert.deepEqual(result.unplaced.map((u) => u[2]), [
      `A 1 from the Master sheet clashed with B 1 (${OVERLAP}) and was not kept; no seat. ${NAMES_A2}`,
      `A 1 from the Master sheet clashed with B 1 (${OVERLAP}) and was not kept; no seat. ${NONE_OF_A}`,
    ]);
    assert.equal(
      seedWarnings({ ...seeded, kept: 2 }, seeded.released, back).at(-1),
      "2 released placements could not be placed in another section and are in needs attention: 1 with the sections that fit named, 1 with no other section that fits the student's week",
    );
    // x00000002 alone: the line says no other section fits, though the release said A 2 fits
    const alone = { assignments: result.assignments.slice(2), unplaced: [["x00000002", "A", "no seat"]] };
    const one = markReleasedUnplaced(seeded.released, alone, withC);
    assert.equal(releasedWarnings(seeded.released, one).at(-1), "1 released placement could not be placed in another section and is in needs attention, with no other section that fits the student's week");
    // a rebuild's head locks, the same count
    const head = { assignments: result.assignments, unplaced: [["x00000001", "A", "no seat"], ["x00000002", "A", "no seat"]] };
    assert.deepEqual(markReleasedUnplaced(seeded.released, head, withC, "head").map((r) => r.fits), [true, false]);
  });
  test("releasedWarnings: one line per pattern, larger first, then the needs-attention count", () => {
    const released = [
      { andrewId: "x00000001", course: "A", from: "A 1", clashWith: "B 1", overlap: "both meet F 3:30 PM–4:50 PM", fits: true, alternates: "" },
      { andrewId: "x00000003", course: "C", from: "C 1", clashWith: "D 1", overlap: "both meet M 10:00 AM–11:20 AM", fits: false, alternates: "" },
      { andrewId: "x00000002", course: "A", from: "A 1", clashWith: "B 1", overlap: "both meet F 3:30 PM–4:50 PM", fits: true, alternates: "" },
    ];
    assert.deepEqual(releasedWarnings(released), [
      "2 students: A 1 was left to the scheduler instead of locked because it clashed with B 1 (both meet F 3:30 PM–4:50 PM)",
      "1 student: C 1 was left to the scheduler instead of locked because it clashed with D 1 (both meet M 10:00 AM–11:20 AM)",
    ]);
    // the needs-attention count: rows whose line names the sections that fit (fits) and rows whose line says that no
    // other section does are counted apart, so the line is true of every row it counts
    const NAMED = "with the sections that fit named";
    const NONE = "with no other section that fits the student's week";
    assert.equal(releasedWarnings(released, [released[0]]).at(-1), `1 released placement could not be placed in another section and is in needs attention, ${NAMED}`);
    assert.equal(releasedWarnings(released, [released[0], released[2]]).at(-1), `2 released placements could not be placed in another section and are in needs attention, ${NAMED}`);
    assert.equal(releasedWarnings(released, [released[1]]).at(-1), `1 released placement could not be placed in another section and is in needs attention, ${NONE}`);
    assert.equal(releasedWarnings(released, [released[1], { ...released[1], andrewId: "x00000004" }]).at(-1), `2 released placements could not be placed in another section and are in needs attention, ${NONE}`);
    assert.equal(releasedWarnings(released, released.slice(0, 2)).at(-1), `2 released placements could not be placed in another section and are in needs attention: 1 ${NAMED}, 1 ${NONE}`);
    assert.equal(releasedWarnings(released, [released[1], ...released]).at(-1), `4 released placements could not be placed in another section and are in needs attention: 2 ${NAMED}, 2 ${NONE}`);
    assert.deepEqual(releasedWarnings([]), []);
    // the dialog's table and the warnings share one grouping and order (releasePatterns); patterns of one size are by
    // from, then clashWith, then overlap, so "A 1" reads before "A 10"
    const patterns = releasePatterns(released);
    assert.deepEqual(
      patterns.map((g) => [g.id, g.from, g.clashWith, g.overlap, g.rows.map((r) => r.andrewId), g.fit]),
      [
        ["A 1|B 1|both meet F 3:30 PM–4:50 PM", "A 1", "B 1", "both meet F 3:30 PM–4:50 PM", ["x00000001", "x00000002"], 2],
        ["C 1|D 1|both meet M 10:00 AM–11:20 AM", "C 1", "D 1", "both meet M 10:00 AM–11:20 AM", ["x00000003"], 0],
      ],
    );
    assert.deepEqual(releasePatterns([]), []);
    const tie = [
      { ...released[1], from: "A 10", clashWith: "B 1" },
      { ...released[1], from: "A 1", clashWith: "B 2" },
      { ...released[1], from: "A 1", clashWith: "B 1" },
    ];
    assert.deepEqual(releasePatterns(tie).map((g) => [g.from, g.clashWith]), [["A 1", "B 1"], ["A 1", "B 2"], ["A 10", "B 1"]]);
    assert.deepEqual(releasedWarnings(tie).map((l) => l.slice(0, 20)), ["1 student: A 1 was l", "1 student: A 1 was l", "1 student: A 10 was "]);
    // seedWarnings puts the counts line first and the same lines after it
    const lines = seedWarnings({ kept: 10, unknown: 0, notInDataset: 0 }, released, [released[1]]);
    assert.equal(lines.length, 4);
    assert.deepEqual(lines.slice(1), releasedWarnings(released, [released[1]]));
    for (const l of lines) assert.doesNotMatch(l, /inside the kept placements|fix them in Review|Save anyway/, "no locked clash is ever reported");
  });
  test("round 9 (review, 2026-11-23): a released row the engine never tried in another section is counted apart, and the warning says so", () => {
    // the engine asked for another course of the row's requirement, which the files give, and did not place it either
    // (engine.released_not_tried_reason): the warning said such a row "could not be placed in another section"
    const C = (section, meetings) => ({ course: "C", section, title: "", units: 12, mini: "F", meetings, capacity: 0, enrolled: 0 });
    const withC = { ...ds, sections: [...ds.sections, C("1", [{ days: "M", start: 600, end: 680 }]), C("2", [{ days: "T", start: 600, end: 680 }])], programs: [program("MISM", ["A", "B", "C"])] };
    const letters = [["x00000001", "A", "A 1"], ["x00000001", "B", "B 1"], ["x00000002", "A", "A 1"], ["x00000002", "B", "B 1"]];
    const seeded = seedFromMaster({ rows: letters }, null, withC);
    const notTried = "the files give this student C in the same requirement, which the build did not place, so the locked A row (left to the scheduler for a clash) was not tried in another section; section 2 is free now";
    assert.ok(notTried.includes(NOT_TRIED));
    const result = {
      assignments: [["x00000001", "B", "B 1", true], ["x00000002", "B", "B 1", true], ["x00000002", "C", "C 1", false]],
      unplaced: [["x00000001", "A", notTried], ["x00000002", "A", "no seat"]],
    };
    const back = markReleasedUnplaced(seeded.released, result, withC);
    assert.deepEqual(back.map((r) => [r.andrewId, r.fits, r.notTried ?? false]), [["x00000001", true, true], ["x00000002", false, false]]);
    assert.equal(result.unplaced[0][2], `A 1 from the Master sheet clashed with B 1 (${OVERLAP}) and was not kept; ${notTried}. Sections of A that fit this student's week: 2 (M 10:00AM-11:20AM).`);
    const NOT_TRIED_LINE = "1 released placement was not tried in another section and is in needs attention: the files give the student another course of the same requirement, which the build did not place";
    assert.deepEqual(releasedWarnings(seeded.released, back).slice(-2), [
      "1 released placement could not be placed in another section and is in needs attention, with no other section that fits the student's week",
      NOT_TRIED_LINE,
    ]);
    assert.deepEqual(releasedWarnings(seeded.released, [back[0]]).slice(-1), [NOT_TRIED_LINE], "no line says it could not be placed");
    assert.equal(
      releasedWarnings(seeded.released, [back[0], { ...back[0], andrewId: "x00000002" }]).at(-1),
      "2 released placements were not tried in another section and are in needs attention: the files give each student another course of the same requirement, which the build did not place",
    );
  });
});

describe("seedWarnings", () => {
  test("says what was kept, what was left to the engine and what was for other students", () => {
    const lines = seedWarnings({ kept: 410, unknown: 7, notInDataset: 3 });
    assert.deepEqual(lines, [
      "410 placements from the Master sheet kept as locked (the office's own placements); 7 name a section not on the courses tab (TBA or missing) and were left to the engine; 3 are for students not in this dataset",
    ]);
    assert.deepEqual(seedWarnings({ kept: 12, unknown: 0, notInDataset: 0 }), [
      "12 placements from the Master sheet kept as locked (the office's own placements)",
    ]);
    assert.deepEqual(seedWarnings({ kept: 12, unknown: 0, notInDataset: 0, notNeeded: 4 }), [
      "12 placements from the Master sheet kept as locked (the office's own placements); 4 were not kept because the student no longer needs that course (an exemption, an exam placement or a course choice)",
    ]);
  });
});

describe("counts and words", () => {
  test("prefers the engine's kept_locked count when it reports one", () => {
    assert.equal(keptLockedCount({ keptLocked: 11 }, 12), 11);
    assert.equal(keptLockedCount({}, 12), 12);
    assert.equal(keptLockedCount({ keptLocked: "11" }, 12), 12);
    assert.equal(keptLockedCount(null, 12), 12);
  });
  test("the toast tail and the newer-dataset words", () => {
    assert.equal(keptToastTail(12), " · 12 kept from the Master sheet");
    assert.ok("A newer dataset was saved for this term since this page loaded.".startsWith(NEWER_DATASET_PREFIX));
    assert.equal(NEWER_DATASET_NOTE, "A newer dataset was saved; building from it.");
    assert.ok(NEWER_DATASET_UNSEEDED_NOTE.startsWith(NEWER_DATASET_NOTE));
  });
  test("the retry on another upload's newer dataset never takes this page's Master letters", () => {
    const seed = { rows: [["x00000001", "95-703", "95-703 A"]] };
    assert.equal(seedForAttempt(seed, "first"), seed);
    assert.equal(seedForAttempt(seed, "newer-dataset"), null);
    assert.equal(seedForAttempt(null, "first"), null);
    // Upload's build passes the seed through this rule on both attempts
    const page = readFileSync(new URL("../app/(app)/upload/page.tsx", import.meta.url), "utf8");
    assert.match(page, /build\(term, datasetId, dataset, head, seedForAttempt\(seed, "first"\)\)/);
    assert.match(page, /build\(retryTerm, latest, saved\.dataset, freshHead, seedForAttempt\(seed, "newer-dataset"\)\)/);
  });
});

// 2026-11-20 (the exemptions slice): Erin answered on Upload which course an MS-DA student takes when the Master sheet
// gives a 90-711 letter and the MS-DA map lists 90-777 only. "They take 90-777" writes course_90-711 = 90-777, so the
// 90-711 letter is not needed; "they take 90-711" writes course_90-777 = 90-711 (a replacement), so it is kept.
describe("seedFromMaster after an answer about the exemptions sheet", () => {
  const msda = (placements) => ({
    students: [{ andrewId: "x00000011", program: "MS-DA" }],
    sections: [{ course: "90-711", section: "A" }, { course: "90-777", section: "A1" }],
    programs: [program("MS-DA", ["90-777"])],
    exemptions: {},
    placements,
    placementGroups: [{ id: "stats", courses: ["90-707", "90-711", "90-777"], programs: [] }],
  });
  const letters = [["x00000011", "90-711", "90-711 A"]];
  test("a 90-711 letter is dropped (not needed) when the mark under 90-711 names 90-777", () => {
    const seeded = seedFromMaster({ rows: letters }, null, msda({ x00000011: { "course_90-711": "90-777" } }));
    assert.deepEqual([seeded.kept, seeded.notNeeded, seeded.assignments], [0, 1, []]);
  });
  test("it is kept when the answer replaces 90-777 with 90-711, and with no answer mark at all", () => {
    assert.equal(seedFromMaster({ rows: letters }, null, msda({ x00000011: { "course_90-777": "90-711" } })).kept, 1);
    assert.equal(seedFromMaster({ rows: letters }, null, msda({})).kept, 1);
    assert.equal(seedFromMaster({ rows: letters }, null, msda({ x00000011: { "course_90-711": "90-711" } })).kept, 1, "a mark naming its own course");
  });
});
