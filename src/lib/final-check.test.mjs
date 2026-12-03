import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { finalCheck, finalRefusal, groupsFor, setsFor, hardConflicts, missingRequired, missingRequiredDetail, missingRequiredMessage, requirementsOf } =
  await import("./final-check.ts");

const sec = (course, section, extra = {}) => ({ course, section, title: "", units: 12, mini: "F", meetings: [], capacity: 0, enrolled: 0, ...extra });
/** Shaped like Erin's checked files: MSPPM lists every alternative of its three choices as a core. */
const ds = () => ({
  v: 1,
  sections: [
    sec("90-707", "A", { meetings: [{ days: "R", start: 570, end: 650 }] }),
    sec("90-711", "A"), sec("90-777", "A1", { mini: "1" }), sec("90-710", "A"), sec("90-709", "B"),
    sec("90-713", "A", { meetings: [{ days: "R", start: 600, end: 680 }] }), sec("90-714", "A"), sec("94-700", "A1", { mini: "1" }), sec("90-727", "A"),
    sec("95-703", "A"),
  ],
  students: [
    { andrewId: "s01", program: "MSPPM" }, { andrewId: "s02", program: "MSPPM" }, { andrewId: "s03", program: "MSPPM" },
    { andrewId: "s04", program: "MSPPM" }, { andrewId: "s05", program: "MEIM" }, { andrewId: "s06", program: "MISM" },
  ],
  programs: [
    { name: "MSPPM", coreCourses: ["90-710", "90-709", "90-707", "90-711", "90-777", "94-700", "90-713", "90-714", "90-727"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" },
    { name: "MEIM", coreCourses: ["90-710", "90-709", "90-707", "90-711", "90-777", "93-861"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" },
    { name: "MISM", coreCourses: ["95-703"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" },
  ],
  exemptions: { s04: ["90-710", "90-709"] },
  placements: {
    s01: { ppm_stats: "90-707", ppm_econ: "90-710", choice_MSPPM_4: "90-713" }, // exam results / picks
    s02: { ppm_stats: "ANY", ppm_econ: "EXEMPT", choice_MSPPM_4: "NONE" },
    s03: { ppmStats: "90-711" }, // an older dataset: camel-cased id, no econ / 713 pick yet
    s05: { ppm_stats: "90-777", ppm_econ: "90-709" },
  },
  placementGroups: [
    { id: "ppm_stats", courses: ["90-707", "90-711", "90-777"], programs: ["MSPPM", "MEIM"] },
    { id: "ppm_econ", courses: ["90-710", "90-709"], programs: ["MSPPM", "MEIM"] },
    { id: "choice_MSPPM_4", courses: ["90-713", "90-714"], programs: ["MSPPM"] },
  ],
});
const A = (aid, course, key = `${course} A`) => [aid, course, key, false];

test("a choice group is one requirement, satisfied by any alternative; alternatives are never counted as cores", () => {
  const d = ds();
  assert.deepEqual(requirementsOf(d, "s01", "MSPPM"), {
    definite: ["94-700", "90-727"],
    groups: [
      { courses: ["90-707", "90-711", "90-777"], pick: "90-707" },
      { courses: ["90-710", "90-709"], pick: "90-710" },
      { courses: ["90-713", "90-714"], pick: "90-713" },
    ],
  });
  // s02: econ EXEMPT drops that group; "either" and "neither" stay one requirement each
  assert.deepEqual(requirementsOf(d, "s02", "MSPPM").groups.map((g) => g.pick), ["ANY", "NONE"]);
  // s04: exempt from both econ courses -> the econ group is gone; definite cores lose nothing else
  assert.deepEqual(requirementsOf(d, "s04", "MSPPM").groups.length, 2);
  assert.deepEqual(requirementsOf(d, "s06", "MISM"), { definite: ["95-703"], groups: [] });
  assert.deepEqual(groupsFor(d, "MISM"), []);
});

test("the engine's own run passes: placed alternatives, unplaced rows for choice gaps, exemptions", () => {
  const d = ds();
  const a = [
    A("s01", "90-707"), A("s01", "90-710"), A("s01", "90-714"), A("s01", "94-700", "94-700 A1"), A("s01", "90-727"), // 90-714 after a manual move: still one of the options
    A("s02", "90-711"), A("s02", "94-700", "94-700 A1"), A("s02", "90-727"), // "either" landed in 90-711; econ exempt
    A("s03", "90-711"), A("s03", "94-700", "94-700 A1"), A("s03", "90-727"), A("s03", "90-709", "90-709 B"), A("s03", "90-714"),
    A("s04", "90-777", "90-777 A1"), A("s04", "94-700", "94-700 A1"), A("s04", "90-727"), A("s04", "90-713"),
    A("s05", "90-777", "90-777 A1"), A("s05", "90-709", "90-709 B"),
    A("s06", "95-703"),
  ];
  const u = [
    ["s02", "90-713", "neither option offered: 90-713 or 90-714 has no sections this term (marked by staff)"],
    ["s05", "93-861", "no sections offered this term"],
  ];
  assert.equal(missingRequired(d, [], a, u), 0);
  const check = finalCheck(d, [], a, u);
  // re-pinned 2026-11-20 (the build plan 3.6): the check also lists students in two courses of one requirement
  assert.deepEqual(check, { conflicts: 0, missing: 0, missingExamples: [], unplaced: 2, stopped: 0, secondAlternative: [] });
  assert.equal(finalRefusal(check), "");
});

// 2026-11-20 (the build plan 3.6): setsFor (models.Dataset.sets_for's twin) and finalCheck's list, never a refusal
test("setsFor: the program's own sets plus a set its curriculum lists one member of, when a Master mark crosses inside it", () => {
  const d = ds();
  const stats = (d.placementGroups ?? []).find((g) => g.courses.includes("90-711"));
  assert.ok(stats, "the fixture's stats set");
  assert.ok(setsFor(d, "s01").includes(stats), "MSPPM lists every member");
  const msda = { programs: [{ name: "MS-DA", coreCourses: ["90-777"] }], placementGroups: [stats], students: [{ andrewId: "x1", program: "MS-DA" }] };
  assert.deepEqual(setsFor({ ...msda, placements: { x1: { "course_90-711": "90-711" } } }, "x1"), [], "its own 90-711 letter");
  assert.deepEqual(setsFor({ ...msda, placements: { x1: { "course_90-777": "90-711" } } }, "x1"), [stats], "the sheet answer");
  assert.deepEqual(setsFor({ ...msda, placements: { x1: { "course_90-711": "90-777" } } }, "x1"), [stats], "the map answer");
  assert.deepEqual(setsFor(msda, "nobody"), []);
  // in two courses of one set: listed, and Mark final is still allowed
  const a = [A("s01", "90-707"), A("s01", "90-711")];
  const check = finalCheck(d, [], a, []);
  assert.deepEqual(check.secondAlternative.map((p) => p.key), ["s01|90-707+90-711"]);
  assert.ok(!finalRefusal({ ...check, missing: 0 }));
});

test("what is really missing is counted once per requirement, with examples, and the scope rule holds", () => {
  const d = ds();
  const a = [A("s01", "90-707"), A("s06", "95-703")];
  const m = missingRequiredDetail(d, [], a, []);
  // s01: econ group, 713/714 group, 94-700, 90-727 -> 4; s02: stats, 713/714, 94-700, 90-727 -> 4; s03: 4 (stats placed via
  // the camel key? no: nothing assigned) -> stats, econ, 713/714, 94-700, 90-727 -> 5; s04: stats, 713/714, 94-700, 90-727 -> 4;
  // s05: stats, econ, 93-861 -> 3; s06: 0
  assert.equal(m.count, 4 + 4 + 5 + 4 + 3);
  assert.deepEqual(m.examples, ["s01 94-700", "s01 90-727", "s01 90-710 or 90-709"]);
  assert.match(missingRequiredMessage(m), /^20 required course\(s\) are neither placed nor listed as unplaced \(e\.g\. s01 94-700, s01 90-727, s01 90-710 or 90-709\); re-run before marking it final\.$/);
  assert.equal(missingRequired(d, ["MISM"], a, []), 4); // s01 is out of scope but has a row, so it counts; s06 (MISM) is fine
  assert.equal(missingRequired(d, ["MISM"], [A("s06", "95-703")], []), 0);
  const u = [["s05", "90-707", "choice needed: no placement or pick recorded for 90-707 or 90-711 or 90-777 — not invented"]];
  assert.equal(missingRequired(d, ["MEIM"], [A("s05", "90-709", "90-709 B")], u), 1); // 93-861 only
});

// review (2026-11-21): a student moved off the course they are exempt from ("Just the named course") holds no course of
// the cell and no unplaced row: Mark final's example names the courses they may take, never the exempt one, as the
// Python twin does (overrides.validate_schedule: "missing one of 90-711 / 90-777")
test("Mark final's example for a first-only student names only the courses they may take", () => {
  const d = {
    v: 1,
    sections: [],
    students: [{ andrewId: "s1", program: "MSPPM" }],
    programs: [{ name: "MSPPM", coreCourses: ["90-707", "90-711", "90-777"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
    exemptions: { s1: ["90-707"] },
    placements: { s1: { "course_90-707": "EXEMPT" } },
    placementGroups: [{ id: "stats", courses: ["90-707", "90-711", "90-777"], programs: ["MSPPM"] }],
    exemptRules: { "MSPPM|90-707;90-711;90-777": "first_only" },
  };
  assert.deepEqual(missingRequiredDetail(d, [], [], []), { count: 1, examples: ["s1 90-711 or 90-777"] });
  assert.equal(
    finalRefusal(finalCheck(d, [], [], [])),
    "1 required course(s) are neither placed nor listed as unplaced (e.g. s1 90-711 or 90-777); re-run before marking it final.",
  );
  // a course of the cell placed, or the engine's own unplaced row, meets it; under "All of them" nothing is required
  assert.equal(missingRequired(d, [], [A("s1", "90-777")], []), 0);
  assert.equal(missingRequired(d, [], [], [["s1", "90-711", "no seat"]]), 0);
  assert.equal(missingRequired({ ...d, exemptRules: { "MSPPM|90-707;90-711;90-777": "whole" } }, [], [], []), 0);
  // a student with no exemption still hears every course of the cell
  assert.deepEqual(missingRequiredDetail({ ...d, exemptions: {}, placements: {} }, [], [], []).examples, ["s1 90-707 or 90-711 or 90-777"]);
});

// review (2026-11-21, round 3): two cells of one program share a course (MSISPM's Python 1 or DFP and Python 2 or DFP
// share 95-888). The build has no TypeScript twin (scheduler/engine.py places; this gate reads the result): this pins
// what Mark final reads of its outcomes for a student exempt from 90-812 under "Just the named course". 95-888 placed
// meets both cells. 95-888 not placed: the engine places the second cell's own first course, 90-819, and lists 95-888
// (engine._fall_back), or lists both when 90-819 cannot be placed either. Never both courses.
test("two cells that share a course: Mark final reads the engine's fall-back as placed and listed", () => {
  const d = {
    v: 1,
    sections: [],
    students: [{ andrewId: "s1", program: "MSISPM" }],
    programs: [{ name: "MSISPM", coreCourses: ["90-812", "90-819", "95-888", "94-700"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
    exemptions: { s1: ["90-812"] },
    placements: { s1: { "course_90-812": "EXEMPT" } },
    placementGroups: [
      { id: "py1", courses: ["90-812", "95-888"], programs: ["MSISPM"] },
      { id: "py2", courses: ["90-819", "95-888"], programs: ["MSISPM"] },
    ],
    exemptRules: { "MSISPM|90-812;95-888": "first_only" },
  };
  const core = A("s1", "94-700");
  const full = ["s1", "95-888", "no seat: every section of 95-888 is full — A full (40 / 40)"];
  assert.deepEqual(requirementsOf(d, "s1", "MSISPM").groups.map((g) => g.courses), [["90-812", "95-888"], ["90-819", "95-888"]]);
  assert.equal(missingRequired(d, [], [core, A("s1", "95-888")], []), 0, "95-888 meets both cells");
  // the fall-back: 90-819 placed for the second cell, 95-888 listed for the first
  const check = finalCheck(d, [], [core, A("s1", "90-819")], [full]);
  assert.deepEqual([check.missing, check.unplaced, check.stopped, check.secondAlternative.length], [0, 1, 0, 0]);
  assert.equal(finalRefusal(check), "");
  // neither could be placed: listed for both
  assert.equal(missingRequired(d, [], [core], [full, ["s1", "90-819", "no seat: every section of 90-819 is full — A full (40 / 40)"]]), 0);
  // 90-819 with no row for 95-888 would leave the first cell missing, named by the course the student may take
  assert.deepEqual(missingRequiredDetail(d, [], [core, A("s1", "90-819")], []), { count: 1, examples: ["s1 95-888"] });
  // both courses held is two courses of one cell: Mark final asks a person to confirm it
  assert.deepEqual(finalCheck(d, [], [core, A("s1", "90-819"), A("s1", "95-888")], []).secondAlternative.map((s) => s.key), ["s1|90-819+95-888"]);
});

// review (2026-11-21, round 4): exempt from the first course of BOTH cells under "Just the named course", each cell
// leaves the student 95-888 only. The build asks for it once and lists it once (engine._spread_cells), and with neither
// a placement nor a row Mark final counts one requirement missing, as overrides.validate_schedule names it once
// ("s1: missing one of 95-888"). It was counted, and named, twice.
test("two cells that leave a student the same course are one missing requirement, not two", () => {
  const d = {
    v: 1,
    sections: [],
    students: [{ andrewId: "s1", program: "MSISPM" }],
    programs: [{ name: "MSISPM", coreCourses: ["90-812", "90-819", "95-888", "94-700"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
    exemptions: { s1: ["90-812", "90-819"] },
    placements: { s1: { "course_90-812": "EXEMPT", "course_90-819": "EXEMPT" } },
    placementGroups: [
      { id: "py1", courses: ["90-812", "95-888"], programs: ["MSISPM"] },
      { id: "py2", courses: ["90-819", "95-888"], programs: ["MSISPM"] },
    ],
    exemptRules: { "MSISPM|90-812;95-888": "first_only", "MSISPM|90-819;95-888": "first_only" },
  };
  const core = A("s1", "94-700");
  assert.deepEqual(requirementsOf(d, "s1", "MSISPM").groups.map((g) => g.courses), [["90-812", "95-888"], ["90-819", "95-888"]]);
  assert.deepEqual(missingRequiredDetail(d, [], [core], []), { count: 1, examples: ["s1 95-888"] });
  assert.equal(
    finalRefusal(finalCheck(d, [], [core], [])),
    "1 required course(s) are neither placed nor listed as unplaced (e.g. s1 95-888); re-run before marking it final.",
  );
  // the one course placed, or the build's one row for it, meets both cells
  assert.equal(missingRequired(d, [], [core, A("s1", "95-888")], []), 0);
  const row = ["s1", "95-888", "no seat: every section of 95-888 is full — A full (40 / 40)"];
  const listed = finalCheck(d, [], [core], [row]);
  assert.deepEqual([listed.missing, listed.unplaced, listed.secondAlternative.length], [0, 1, 0]);
  // cells that leave different courses are still counted each: exempt from 90-812 only, the second cell is undecided
  const one = { ...d, exemptions: { s1: ["90-812"] }, placements: { s1: { "course_90-812": "EXEMPT" } } };
  assert.deepEqual(missingRequiredDetail(one, [], [core], []), { count: 2, examples: ["s1 95-888", "s1 90-819 or 95-888"] });
  // and two such students are a miss each (with 94-700 placed for both)
  const two = { ...d, students: [...d.students, { andrewId: "s2", program: "MSISPM" }], exemptions: { ...d.exemptions, s2: ["90-812", "90-819"] } };
  assert.deepEqual(missingRequiredDetail(two, [], [core, A("s2", "94-700")], []), { count: 2, examples: ["s1 95-888", "s2 95-888"] });
});

// 2026-11-05 (the owner's rule): no built-in stats / econ / python groups; a dataset whose files gave none has none
test("a dataset without groups of its own has none: every listed core is required", () => {
  const d = { ...ds(), placementGroups: [], placements: {} };
  assert.deepEqual(groupsFor(d, "MSPPM"), []);
  assert.deepEqual(requirementsOf(d, "s01", "MSPPM").definite, ["90-710", "90-709", "90-707", "90-711", "90-777", "94-700", "90-713", "90-714", "90-727"]);
});

test("finalRefusal names time conflicts first", () => {
  const d = ds();
  const a = [A("s01", "90-707"), A("s01", "90-713")]; // both Thursday, overlapping
  assert.equal(hardConflicts(d, a).length, 1);
  assert.match(finalRefusal(finalCheck(d, [], a, [])), /1 time conflict\(s\)/);
});

// round 10 stream L
test("round 10 (L1): a version with requests the build stopped before placing can't be marked final", async () => {
  const { STOPPED_PREFIX, stoppedRows } = await import("./final-check.ts");
  const { readFileSync } = await import("node:fs");
  // the engine's words, character for character (scheduler/engine.py STOPPED_REASON)
  const engine = readFileSync(new URL("../../scheduler/engine.py", import.meta.url), "utf8");
  assert.ok(engine.includes(`STOPPED_REASON = "${STOPPED_PREFIX}"`), "final-check.ts and the engine use the same reason");
  const d = ds();
  const a = [A("s06", "95-703")];
  const u = [
    ["s05", "93-861", "no sections offered this term"],
    ["s01", "90-707", STOPPED_PREFIX],
    ["s02", "90-711", STOPPED_PREFIX],
  ];
  assert.equal(stoppedRows(u), 2);
  // listed, so the missing-course count alone would let it through: the gate counts the stopped rows itself
  const check = { ...finalCheck(d, ["MISM"], a, u), missing: 0 };
  assert.equal(check.stopped, 2);
  const refusal = finalRefusal(check);
  assert.equal(refusal, "This version has 2 request(s) the build stopped before placing, at the time limit; build again with fewer programs, or place them, before marking it final.");
  assert.doesNotMatch(refusal, /\d s\b|seconds/, "the limit is named, never in seconds");
  // placed by hand (or built again), the rows go and so does the refusal
  assert.equal(finalRefusal({ ...check, stopped: stoppedRows(u.slice(0, 1)) }), "");
});

// the owner's rule (2026-11-05): a Friday overlap is permitted; Monday to Thursday it is a time conflict
test("a Friday overlap is no time conflict and is counted on its own; Mon–Thu stays a conflict; TBA is an unresolved time", async () => {
  const { fridayOverlaps, unresolvedTimes, clash } = await import("./final-check.ts");
  // 90-711 A (MW + F 3:30) and 90-777 A (TR + F 3:30): the MS-DA case
  const d = {
    sections: [
      sec("90-711", "A", { meetings: [{ days: "MW", start: 570, end: 650 }, { days: "F", start: 930, end: 1010 }] }),
      sec("90-777", "A", { meetings: [{ days: "TR", start: 570, end: 650 }, { days: "F", start: 930, end: 1010 }] }),
      sec("90-777", "B", { meetings: [{ days: "W", start: 600, end: 680 }] }),
      sec("93-861", "A"), // TBA: no meeting time
    ],
  };
  const fri = [A("s1", "90-711"), ["s1", "90-777", "90-777 A", false]];
  assert.equal(hardConflicts(d, fri).length, 0);
  assert.deepEqual(fridayOverlaps(d, fri), [["s1", "90-711 A", "90-777 A"]]);
  const wed = [A("s1", "90-711"), ["s1", "90-777", "90-777 B", false]];
  assert.deepEqual(hardConflicts(d, wed), [["s1", "90-711 A", "90-777 B"]]);
  assert.equal(fridayOverlaps(d, wed).length, 0);
  // "F" as a mini (full semester) is not Friday: two full-semester Thursday sections still clash
  assert.ok(clash({ mini: "F", meetings: [{ days: "R", start: 0, end: 60 }] }, { mini: "F", meetings: [{ days: "R", start: 30, end: 90 }] }));
  const tba = [["s2", "93-861", "93-861 A", false]];
  assert.deepEqual(unresolvedTimes(d, tba), [["s2", "93-861 A"]]);
  assert.equal(hardConflicts(d, [...tba, ["s2", "90-711", "90-711 A", false]]).length, 0);
});

// the owner's exemption edge cases (2026-11-05), TS twin of tests/test_exemption_edges.py
test("exemption edges: several EXEMPTs, a replacement, one member exempt, and no cross-program OR", () => {
  const stats = { id: "choice_MSPPM_stats", courses: ["90-707", "90-711", "90-777"], programs: ["MSPPM"] };
  const econ = { id: "choice_MSPPM_econ", courses: ["90-710", "90-709"], programs: ["MSPPM"] };
  const hcaOr = { id: "or_hca", courses: ["90-819", "95-888"], programs: ["HCA"] };
  const programs = [
    { name: "MSPPM", coreCourses: ["90-707", "90-711", "90-777", "90-710", "90-709", "94-700"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" },
    { name: "AIM-16", coreCourses: ["95-796", "95-888", "95-703"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" },
  ];
  const d = (placements, exemptions = {}) => ({ sections: [], students: [], programs, exemptions, placements, placementGroups: [stats, econ, hcaOr] });
  // case 1: stats and econ both EXEMPT -> only 94-700, no group left to pick
  let r = requirementsOf(d({ s1: { "course_90-707": "EXEMPT", "course_90-710": "EXEMPT" } }), "s1", "MSPPM");
  assert.deepEqual(r, { definite: ["94-700"], groups: [] });
  // case 2: EXEMPT stats + a replacement for 94-700
  r = requirementsOf(d({ s1: { "course_90-707": "EXEMPT", "course_94-700": "95-796" }, }), "s1", "MSPPM");
  assert.deepEqual(r.definite, ["95-796"]);
  assert.deepEqual(r.groups.map((g) => g.courses), [["90-710", "90-709"]]);
  // case 3: exempt from one member waives the group
  r = requirementsOf(d({}, { s1: ["90-777"] }), "s1", "MSPPM");
  assert.deepEqual(r.groups.map((g) => g.courses), [["90-710", "90-709"]]);
  // case 6: AIM EXEMPT 95-888 keeps HCA's OR out
  assert.deepEqual(groupsFor(d({}), "AIM-16"), []);
  r = requirementsOf(d({ s1: { "course_95-796": "EXEMPT", "course_95-888": "EXEMPT" } }), "s1", "AIM-16");
  assert.deepEqual(r, { definite: ["95-703"], groups: [] });
});
