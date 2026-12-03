// node --test "src/app/(app)/results/logic.test.mjs"  (Node >= 23.6 strips the types from logic.ts; ts-resolve finds
// the "@/lib/units" import localStudentRows reads the freed units from, review 2026-11-21)
import assert from "node:assert/strict";
import { test } from "node:test";
import "../../../lib/ts-resolve.mjs";

const { allProgramsStat, clash, clashes, courseChoices, courseLabel, courseMatcher, flaggedConflicts, hasUnitTargets, longDayDetails, inputVersions, localSectionRows, localStudentRows, programOptionLabel, programStats, programSummary, scarcest } = await import("./logic.ts");

const sec = (course, section, mini, days, start, end) => ({ course, section, mini, meetings: [{ days, start, end }] });

test("clash: shared mini, day and time; full semester overlaps both minis; touching is fine", () => {
  assert.ok(clash(sec("a", "A", "1", "MW", 540, 620), sec("b", "A", "1", "W", 600, 680)));
  assert.ok(!clash(sec("a", "A", "1", "MW", 540, 620), sec("b", "A", "2", "MW", 540, 620)));
  assert.ok(clash(sec("a", "A", "F", "TR", 540, 620), sec("b", "A", "2", "R", 560, 600)));
  assert.ok(!clash(sec("a", "A", "1", "MW", 540, 620), sec("b", "A", "1", "MW", 620, 700)));
  assert.ok(!clash(sec("a", "A", "1", "MW", 540, 620), sec("b", "A", "1", "TR", 540, 620)));
  const three = [
    sec("a", "A", "F", "M", 540, 620),
    sec("b", "A", "1", "M", 600, 650),
    sec("c", "A", "2", "M", 610, 640),
  ];
  assert.equal(clashes(three).length, 2);
});

test("inputVersions counts distinct files of each kind up to the dataset", () => {
  const ds = (id, at, sections, students) => ({
    id,
    uploadedAt: at,
    inputs: { sections: { sha256: sections }, students: { sha256: students } },
  });
  const all = [ds("d3", "2027-03", "s2", "t1"), ds("d2", "2027-02", "s2", "t1"), ds("d1", "2027-01", "s1", "t1")];
  assert.deepEqual(inputVersions(all, "d3"), [
    ["sections", 2],
    ["students", 1],
  ]);
  assert.deepEqual(inputVersions(all, "d1"), [
    ["sections", 1],
    ["students", 1],
  ]);
  assert.deepEqual(inputVersions(all, "nope"), []);
});

test("scarcest: fewest sections first, then most demand", () => {
  const sections = [
    sec("x", "A", "F", "M", 0, 1),
    sec("x", "B", "F", "M", 0, 1),
    sec("y", "A", "F", "M", 0, 1),
    sec("z", "A", "F", "M", 0, 1),
  ];
  const a = [
    ["s1", "x", "x A", false],
    ["s1", "y", "y A", false],
    ["s2", "z", "z A", false],
    ["s3", "z", "z A", false],
  ];
  assert.deepEqual(
    scarcest(sections, a, [
      ["s4", "y", "why"],
      ["s5", "q", "no sections"],
    ]).map((c) => [c.course, c.students]),
    [
      ["y", 2],
      ["z", 2],
      ["x", 1],
    ],
  );
});


test("flaggedConflicts names the student, course, section, and conflicting section", () => {
  const sections = [sec("95-703", "A", "1", "MW", 540, 620), sec("95-891", "B", "1", "W", 600, 680)];
  const rows = flaggedConflicts(sections, [
    ["x00000001", "95-703", "95-703 A", true],
    ["x00000001", "95-891", "95-891 B", true],
    ["x00000002", "95-703", "95-703 A", false],
  ]);
  assert.deepEqual(rows, [
    { student: "x00000001", course: "95-703", section: "95-703 A", conflictsWith: "95-891 B" },
  ]);
});

test("flaggedConflicts puts the overridden course in Course/Section", () => {
  const sections = [sec("95-796", "A", "1", "MW", 540, 620), sec("95-891", "B", "1", "W", 600, 680)];
  const assignments = [
    ["s7a54c41", "95-796", "95-796 A", false],
    ["s7a54c41", "95-891", "95-891 B", true],
  ];
  const byLock = flaggedConflicts(sections, assignments);
  assert.deepEqual(byLock, [
    { student: "s7a54c41", course: "95-891", section: "95-891 B", conflictsWith: "95-796 A" },
  ]);
  const unlocked = [
    ["s7a54c41", "95-796", "95-796 A", false],
    ["s7a54c41", "95-891", "95-891 B", false],
  ];
  const byPrefer = flaggedConflicts(sections, unlocked, ["95-891 B"]);
  assert.deepEqual(byPrefer, [
    { student: "s7a54c41", course: "95-891", section: "95-891 B", conflictsWith: "95-796 A" },
  ]);
});

test("local section and student rows paint from cached assignments", () => {
  const sections = [
    { ...sec("95-703", "A", "1", "MW", 540, 620), title: "A", units: 6, capacity: 30, enrolled: 2 },
    { ...sec("95-703", "B", "1", "TR", 540, 620), title: "B", units: 6, capacity: 30, enrolled: 0 },
  ];
  const assignments = [["s1", "95-703", "95-703 A", false]];
  const rows = localSectionRows(sections, assignments);
  assert.equal(rows[0].assigned, 1);
  assert.equal(rows[0].totalLoad, 3);
  assert.equal(rows[1].assigned, 0);
  // re-pinned 2026-11-10 (PR 3): the browser no longer works out a target or a spread of its own (it was a
  // seats-proportional copy that could disagree with the engine's by typed max); both wait for the engine's report
  assert.equal(rows[0].target, null);
  assert.equal(rows[0].courseSpread, null);
  const students = localStudentRows(
    {
      v: 1,
      sections,
      students: [{ andrewId: "s1", program: "BIDA" }],
      programs: [{ name: "BIDA", coreCourses: ["95-703"], coreUnitTarget: 48, electiveUnits: 12, advisorEmails: "", directorEmails: "" }],
      exemptions: { s1: ["95-703"] },
    },
    assignments,
    [["s1", "95-800", "full"]],
    480,
  );
  assert.equal(students[0].scheduledUnits, 6);
  assert.equal(students[0].unplacedCourses, "95-800");
  assert.equal(students[0].exemptions, "95-703");
});

test("long day detail measures gaps and keeps minis and weekends separate", () => {
  const sections = [sec("a", "A", "F", "MS", 540, 600), sec("b", "B", "1", "MS", 1020, 1080), sec("c", "C", "2", "M", 600, 660)];
  const rows = longDayDetails(sections, 480);
  assert.deepEqual(rows.map(r => [r.mini, r.day, r.start, r.end]), [["1", "M", 540, 1080], ["1", "S", 540, 1080]]);
  assert.deepEqual(rows[0].sections, ["a A", "b B"]);
  assert.deepEqual(longDayDetails(sections, 540), []);
});

test("programStats counts students, placed, and needs-attention", () => {
  const dataset = {
    programs: [{ name: "BIDA" }, { name: "MSPPM" }],
    students: [
      { andrewId: "a", program: "BIDA" },
      { andrewId: "b", program: "BIDA" },
      { andrewId: "c", program: "MSPPM" },
    ],
  };
  const stats = programStats(dataset, [["a", "95-703", "95-703 A", false]], [["b", "95-703", "no section"]]);
  assert.deepEqual(stats.find((p) => p.name === "BIDA"), {
    name: "BIDA",
    students: 2,
    placed: 1,
    needsAttention: 1,
    attentionNote: "1 need 95-703 (no section)",
  });
  assert.deepEqual(stats.find((p) => p.name === "MSPPM"), {
    name: "MSPPM",
    students: 1,
    placed: 0,
    needsAttention: 0,
    attentionNote: "",
  });
});

test("programStats counts a student with any leftover request as not fully placed", () => {
  const dataset = {
    programs: [{ name: "MEIM" }],
    students: [
      { andrewId: "m1", program: "MEIM" },
      { andrewId: "m2", program: "MEIM" },
    ],
  };
  const stats = programStats(
    dataset,
    [
      ["m1", "90-718", "90-718 A", false],
      ["m2", "90-718", "90-718 A", false],
    ],
    [
      ["m1", "93-861", "no sections this term"],
      ["m2", "93-861", "no sections this term"],
    ],
  );
  assert.deepEqual(stats[0], {
    name: "MEIM",
    students: 2,
    placed: 0,
    needsAttention: 2,
    attentionNote: "2 need 93-861 (no sections this term)",
  });
});

test("the program filter's words: a short option label, the sentence on its own line, all programs together", () => {
  const meim = { name: "MEIM", students: 38, placed: 0, needsAttention: 38, attentionNote: "38 need 93-861 (no sections offered this term)" };
  const aim = { name: "AIM", students: 1, placed: 1, needsAttention: 0, attentionNote: "" };
  assert.equal(programOptionLabel(meim), "MEIM · 38 students");
  assert.equal(programOptionLabel(aim), "AIM · 1 student");
  assert.equal(programSummary(meim), "38 students · 0 fully placed · 38 need 93-861 (no sections offered this term)");
  assert.equal(programSummary(aim), "1 student · 1 fully placed");
  assert.equal(programSummary({ ...aim, students: 2, needsAttention: 1, attentionNote: "" }), "2 students · 1 fully placed · 1 need attention");
  const all = allProgramsStat([meim, aim]);
  assert.deepEqual(all, { name: "All programs", students: 39, placed: 1, needsAttention: 38, attentionNote: meim.attentionNote });
  assert.equal(programOptionLabel(all), "All programs · 39 students");
});

test("round 8 F17: a program with no unit target on file gives null targets, and hasUnitTargets says when the column is empty for everyone", () => {
  const sections = [{ ...sec("95-703", "A", "1", "MW", 540, 620), title: "A", units: 6, capacity: 30, enrolled: 0 }];
  // the school workbooks carry no program settings: the import leaves every target at 0
  const dataset = {
    v: 1,
    sections,
    students: [{ andrewId: "x00000001", program: "MSPPM" }, { andrewId: "x00000002", program: "MSPPM" }],
    programs: [{ name: "MSPPM", coreCourses: ["95-703"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
    exemptions: {},
  };
  const rows = localStudentRows(dataset, [["x00000001", "95-703", "95-703 A", false]], [], 480);
  assert.equal(rows[0].scheduledUnits, 6);
  assert.equal(rows[0].coreUnitTarget, null);
  assert.equal(rows[0].unitsVsTarget, null);
  assert.equal(hasUnitTargets(rows), false, "no target anywhere: the page hides the units-vs-target columns");
  // one program with a real target is enough to keep them
  assert.equal(hasUnitTargets([{ coreUnitTarget: null }, { coreUnitTarget: 48 }]), true);
  assert.equal(hasUnitTargets([]), false);
});

// Round 8.1 review (F1-F5): the spread tile is coloured by SPREAD_OK alone, as on the Dashboard and in History; the
// note only says how many rows of the worst section are locked and how many seats were taken there before this run.
// Round 8.2 (review §4.4): it reads "in A1: …", what is in that section rather than a cause, and Results shows it only
// while the spread is above SPREAD_OK (at a spread of 1 it read like the reason for a 1-seat gap).
const spreadSec = (course, section, capacity, enrolled = 0) => ({ course, section, title: "t", mini: "1", capacity, enrolled, meetings: [] });
const spreadRows = (n, key, locked, start = 0) =>
  Array.from({ length: n }, (_, i) => [`test${String(start + i + 1).padStart(4, "0")}`, key.split(" ")[0], key, locked]);
// PR 3 (2026-11-10): localSectionRows leaves the target and the spread to the engine's report, so these rows stand in
// for it: equal maxes, an equal share each, and the spread as the engine gives it (the gap from target)
const reported = (sections, assignments) => {
  const rows = localSectionRows(sections, assignments);
  const byCourse = Map.groupBy(rows, (r) => r.course);
  for (const [, g] of byCourse) {
    const share = g.reduce((a, r) => a + r.totalLoad, 0) / g.length;
    const devs = g.map((r) => r.totalLoad - share);
    for (const r of g) Object.assign(r, { target: share, courseSpread: Math.max(...devs) - Math.min(...devs) });
  }
  return rows;
};

test("round 8.1 review F1-F5: the spread note counts the worst section's locked rows and prior seats, and decides no colour", async () => {
  const { spreadCause, spreadNote } = await import("./logic.ts");
  // the old demo: 11 locked rows in A1 on top of 10 seats already there, B1 and H2 with only their prior seats
  const demo = [spreadSec("94-700", "A1", 40, 10), spreadSec("94-700", "B1", 40, 5), spreadSec("94-700", "H2", 40, 4)];
  const demoRows = spreadRows(11, "94-700 A1", true);
  const cause = spreadCause(reported(demo, demoRows), demoRows);
  assert.deepEqual(cause, { course: "94-700", section: "A1", locked: 11, prior: 10 }, "counts only: no 'explained' verdict");
  assert.equal(spreadNote(cause), " · in A1: 11 locked rows, 10 seats taken before this run");
  // F3: rows staff moved by hand (or Ask applied) are locked too, so the note never says where a locked row came from
  assert.doesNotMatch(spreadNote(cause), /Master sheet/);
  const moved = spreadRows(3, "94-700 A1", true);
  const two = [spreadSec("94-700", "A1", 40), spreadSec("94-700", "B1", 40)];
  assert.equal(spreadNote(spreadCause(reported(two, moved), moved)), " · in A1: 3 locked rows");
  // F5: a spread from prior enrollment alone says so (it said nothing before)
  const prior = [spreadSec("94-700", "A1", 40, 20), spreadSec("94-700", "B1", 40), spreadSec("94-700", "C1", 40)];
  const placed = [...spreadRows(2, "94-700 B1", false, 100), ...spreadRows(2, "94-700 C1", false, 200)];
  const priorCause = spreadCause(reported(prior, placed), placed);
  assert.deepEqual(priorCause, { course: "94-700", section: "A1", locked: 0, prior: 20 });
  assert.equal(spreadNote(priorCause), " · in A1: 20 seats taken before this run");
  assert.equal(spreadNote({ section: "B1", locked: 1, prior: 1 }), " · in B1: 1 locked row, 1 seat taken before this run");
  // F1 (a tie between a locked and a build-placed section): counts for the section named, and no verdict
  const tie = [spreadSec("94-700", "A1", 40), spreadSec("94-700", "B1", 40), spreadSec("94-700", "C1", 40)];
  const tieRows = [...spreadRows(15, "94-700 A1", true), ...spreadRows(15, "94-700 B1", false, 100)];
  assert.deepEqual(spreadCause(reported(tie, tieRows), tieRows), { course: "94-700", section: "A1", locked: 15, prior: 0 });
  // nothing locked and nothing there before: no note
  const free = spreadRows(4, "94-700 A1", false);
  assert.equal(spreadNote(spreadCause(reported(two, free), free)), "");
  assert.equal(spreadNote(null), "");
  assert.equal(spreadCause([], []), null);
  // PR 3: before the engine's report there is no worst course, so no note
  assert.equal(spreadCause(localSectionRows(demo, demoRows), demoRows), null);
});

test("round 8.1 review F1/F2/F4: one run is the same colour on Results, the Dashboard and History", async () => {
  const { readFileSync } = await import("node:fs");
  const src = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  const results = src("./page.tsx");
  const dashboard = src("../page.tsx");
  const history = src("../history/page.tsx");
  // the tile is green at SPREAD_OK or less and amber above it, whatever is locked (no exemption from the note)
  assert.match(results, /tone=\{s\.maxSectionSpread <= SPREAD_OK \? "ok" : "warn"\}/);
  assert.doesNotMatch(results, /explained/);
  assert.doesNotMatch(src("./logic.ts"), /explained/);
  // round 8.2 (review §4.4): the note shows only on an amber tile, by the same SPREAD_OK, and is the tile's one tail
  assert.match(results, /const causeNote = s\.maxSectionSpread > SPREAD_OK \? spreadNote\(cause\) : "";/);
  assert.match(results, /`seats off its share of the course · \$\{worst\.course\}\$\{causeNote\}`/);
  assert.equal((results.match(/spreadNote\(/g) ?? []).length, 1, "no other place appends the note regardless of the spread");
  // 2026-11-19 (review of #157): the same rule, except a run saved under the old measure, which is never coloured
  assert.match(dashboard, /tone=\{sum && !oldSpreadMeasure\(sum\) \? \(sum\.maxSectionSpread > SPREAD_OK \? "warn" : "ok"\) : undefined\}/);
  // a spread above SPREAD_OK is the warning colour in every table, as in History
  assert.match(dashboard, /v > SPREAD_OK \? "tone-warn strong" : undefined/);
  assert.doesNotMatch(dashboard, /SPREAD_OK \? "tone-bad/);
  assert.equal((history.match(/> SPREAD_OK && "tone-warn strong"/g) ?? []).length, 2);
});

test("round 8.1 B4: one spread threshold on Results, the dashboard and History", async () => {
  const { readFileSync } = await import("node:fs");
  const { SPREAD_OK } = await import("../../../lib/spread.ts");
  assert.equal(SPREAD_OK, 2);
  const src = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  const results = src("./page.tsx");
  const dashboard = src("../page.tsx");
  const history = src("../history/page.tsx");
  assert.match(results, /maxSectionSpread <= SPREAD_OK/);
  assert.match(results, /courseSpread > SPREAD_OK/);
  assert.equal((dashboard.match(/> SPREAD_OK/g) ?? []).length, 2);
  assert.equal((history.match(/> SPREAD_OK/g) ?? []).length, 2);
  for (const text of [results, dashboard, history]) {
    assert.doesNotMatch(text, /(maxSectionSpread|courseSpread) (>|<=) \d/, "a spread compared with a number instead of SPREAD_OK");
  }
  // the nav label is "Students": the stale "Adjust students" link text is gone from Results
  assert.doesNotMatch(results, /Adjust students/);
});

// Round 9 wave 2 (QA U8): the Results course filter lists "code · title" and is searchable.
test("courseLabel and courseChoices: 'code · title', one per course, sorted by code", () => {
  assert.equal(courseLabel("95-703", "Database Management"), "95-703 · Database Management");
  assert.equal(courseLabel("95-703", "  "), "95-703", "no title: the code alone");
  assert.equal(courseLabel("95-703", null), "95-703");
  const rows = [
    { course: "95-703", title: "Database Management" },
    { course: "90-707", title: "" },
    { course: "95-703", title: "Database Management" },
    { course: "90-707", title: "Policy Analysis" },
  ];
  assert.deepEqual(courseChoices(rows), [
    { code: "90-707", label: "90-707 · Policy Analysis" },
    { code: "95-703", label: "95-703 · Database Management" },
  ]);
});

test("courseMatcher: empty shows all; a picked entry or a typed code is that course; other text searches code and title", () => {
  const rows = [
    { course: "95-703", title: "Database Management" },
    { course: "95-7030", title: "Data Lab" },
    { course: "90-707", title: "Policy Analysis" },
  ];
  const choices = courseChoices(rows);
  const keep = (q) => rows.filter(courseMatcher(q, choices)).map((r) => r.course);
  assert.deepEqual(keep(""), ["95-703", "95-7030", "90-707"]);
  assert.deepEqual(keep("95-703 · Database Management"), ["95-703"], "the datalist entry");
  assert.deepEqual(keep("95-703"), ["95-703"], "a whole code is that course, not every code it starts");
  assert.deepEqual(keep("DATA"), ["95-703", "95-7030"], "part of a title, any case");
  assert.deepEqual(keep("90-7"), ["90-707"], "part of a code");
  assert.deepEqual(keep("nothing like it"), []);
  // round 9 (review): a picked entry, edited, still finds its course
  assert.deepEqual(keep("95-703 · Database Manage"), ["95-703"], "a picked entry with letters taken off");
  assert.deepEqual(keep("95-703 · Data"), ["95-703"], "code · part of the title");
  assert.deepEqual(keep("95-703 ·"), ["95-703"]);
  assert.deepEqual(keep("703 database"), ["95-703"], "code and title with a plain space");
});

test("clash: a Friday overlap is permitted (the owner's rule, 2026-11-05); Mon–Thu still clashes", () => {
  assert.ok(!clash(sec("a", "A", "F", "F", 930, 1010), sec("b", "A", "F", "F", 930, 1010)));
  assert.ok(clash(sec("a", "A", "F", "RF", 930, 1010), sec("b", "A", "F", "RF", 930, 1010)), "Thursday still clashes");
  assert.ok(!clash(sec("a", "A", "F", "MF", 930, 1010), sec("b", "A", "F", "TF", 930, 1010)));
});
