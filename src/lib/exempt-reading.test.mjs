// node --test src/lib/exempt-reading.test.mjs: Upload's "how each exemption was read" summary (2026-11-20, the owner).
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { exemptReadCount, exemptReadingRows, exemptReadLine, exemptReadHeadline, exemptReadRowKey, exemptReadTotal } = await import("./exempt-reading.ts");

const STATS = { id: "stats", courses: ["90-707", "90-711", "90-777"], programs: ["MSPPM"] };
// 2026-11-20 (the owner): the saved answer is per program AND cell, keyed by the cell's exact course list
const K_STATS = "MSPPM|90-707;90-711;90-777";
const ds = (over = {}) => ({
  programs: [{ name: "MSPPM", coreCourses: ["90-707", "90-711", "90-777", "95-888", "94-700"] }],
  students: [
    { andrewId: "s1", program: "MSPPM" },
    { andrewId: "s2", program: "MSPPM" },
    { andrewId: "s3", program: "MSPPM" },
  ],
  exemptions: {},
  placements: {},
  placementGroups: [STATS],
  ...over,
});

test("no exemptions: no rows, and the headline says so", () => {
  assert.deepEqual(exemptReadingRows(ds()), []);
  assert.equal(exemptReadHeadline([]), "No exemptions were read from the files.");
});

test("a single-course requirement reads as 'no course', whatever the rule", () => {
  const rows = exemptReadingRows(ds({ exemptions: { s1: ["95-888"] } }), { [K_STATS]: "first_only", "MSPPM|95-888;95-588": "first_only" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, "single");
  assert.match(exemptReadLine(rows[0]), /no course \(a single-course requirement\)/);
});

test("a multi-course cell, unanswered: not answered yet (the build asks; the whole requirement is waived until then)", () => {
  const rows = exemptReadingRows(ds({ exemptions: { s1: ["90-707"], s2: ["90-707"] } }), {});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, "multi");
  assert.equal(rows[0].count, 2);
  assert.deepEqual(rows[0].cell, STATS.courses);
  assert.match(exemptReadLine(rows[0]), /not answered yet/i);
});

test("a multi-course cell, whole: the requirement is waived; first-only: moved up to the others", () => {
  const whole = exemptReadingRows(ds({ exemptions: { s1: ["90-707"] } }), { [K_STATS]: "whole" });
  assert.equal(whole[0].key, K_STATS);
  assert.match(exemptReadLine(whole[0]), /all of them\. No course from this requirement/);
  const first = exemptReadingRows(ds({ exemptions: { s1: ["90-707"] } }), { [K_STATS]: "first_only" });
  assert.deepEqual(first[0].others, ["90-711", "90-777"]);
  assert.match(exemptReadLine(first[0]), /just the named course\. Moved to one of the others \(90-711 or 90-777\)\. The build spreads them evenly\./);
});

test("review: each student is read as the build reads them: a placement in another course, exempt from every course, exempt from two", () => {
  const read = ds({
    // s1: exempt from 90-707 but the Master sheet places them in 90-711 (the placement decides)
    // s2: exempt from all three (no course, whatever the answer)
    // s3: exempt from 90-707 and 90-711 (first-only can only move them to 90-777)
    exemptions: { s1: ["90-707"], s2: ["90-707", "90-711", "90-777"], s3: ["90-707", "90-711"] },
    placements: { s1: { "course_90-711": "90-711" } },
  });
  for (const rules of [{}, { [K_STATS]: "whole" }, { [K_STATS]: "first_only" }]) {
    const rows = exemptReadingRows(read, rules);
    const lines = rows.map((r) => exemptReadLine(r));
    const takes = rows.find((r) => r.outcome === "takes");
    assert.deepEqual([takes.course, takes.count, takes.takes], ["90-707", 1, "90-711"]);
    assert.match(exemptReadLine(takes), /1 student exempt from 90-707 .*: takes 90-711, the course their placement names\./);
    const none = rows.filter((r) => r.outcome === "none");
    assert.deepEqual(none.map((r) => [r.course, r.count]), [["90-707", 1], ["90-711", 1], ["90-777", 1]], "s2, once per course");
    for (const r of none) assert.match(exemptReadLine(r), /exempt from every course of it\. No course from this requirement\./);
    // only s3's answer matters: the Policies list and the question count the same students
    const ruled = rows.filter((r) => r.outcome === "rule");
    assert.deepEqual(ruled.map((r) => [r.course, r.count, r.others]), [["90-707", 1, ["90-777"]], ["90-711", 1, ["90-777"]]]);
    if (rules[K_STATS] === "first_only") {
      for (const r of ruled) assert.match(exemptReadLine(r), /just the named course\. Moved to 90-777\.$/, "never to a course they are exempt from");
      assert.ok(!lines.some((l) => /Moved to one of 90-711/.test(l)));
    }
  }
});

test("review: a first-only student with one course left is moved to it, and a preference is promised only with the setting on", () => {
  const ECON = { id: "econ", courses: ["90-710", "90-709"], programs: ["MSPPM"] };
  const two = ds({
    programs: [{ name: "MSPPM", coreCourses: ["90-707", "90-711", "90-777", "90-710", "90-709"] }],
    exemptions: { s1: ["90-710"] },
    placementGroups: [STATS, ECON],
  });
  const [row] = exemptReadingRows(two, { "MSPPM|90-710;90-709": "first_only" });
  assert.equal(exemptReadLine(row), "1 student exempt from 90-710 in the requirement (90-710; 90-709): just the named course. Moved to 90-709.");
  const [many] = exemptReadingRows(ds({ exemptions: { s1: ["90-707"] } }), { [K_STATS]: "first_only" });
  assert.doesNotMatch(exemptReadLine(many), /prefer/);
  assert.match(exemptReadLine(many, true), /The build uses a student's preferred course first, then spreads the rest evenly\./);
});

test("whatever course the tab names is read (not hard-coded first): exempt from 90-777 moves up to 90-707 or 90-711", () => {
  const first = exemptReadingRows(ds({ exemptions: { s1: ["90-777"] } }), { [K_STATS]: "first_only" });
  assert.equal(first[0].course, "90-777");
  assert.deepEqual(first[0].others, ["90-707", "90-711"]);
});

test("grouped by program and course, counted, and the total is the sum", () => {
  const rows = exemptReadingRows(ds({ exemptions: { s1: ["90-707"], s2: ["90-707"], s3: ["95-888"] } }), {});
  assert.equal(rows.length, 2); // 90-707 (x2) and 95-888 (x1)
  assert.equal(exemptReadTotal(rows), 3);
  assert.match(exemptReadHeadline(rows), /3 exemptions read/);
});

test("the answer is read for the cell's exact course list: another cell's, another program's or an old cell's answer is not this one", () => {
  const read = (rules) => exemptReadingRows(ds({ exemptions: { s1: ["90-707"] } }), rules)[0];
  assert.equal(read({ "MSPPM|90-707;90-711": "first_only" }).rule, undefined, "the cell before the map added 90-777");
  assert.equal(read({ "MSISPM|90-707;90-711;90-777": "first_only" }).rule, undefined, "another program's cell");
  assert.equal(read({ MSPPM: "first_only" }).rule, undefined, "a bare program is not a cell key");
  assert.match(exemptReadLine(read({ "MSPPM|90-707;90-711": "first_only" })), /not answered yet/);
  assert.match(exemptReadLine(read({})), /in the requirement \(90-707; 90-711; 90-777\)/);
});

test("review (2026-11-21): unanswered or 'All of them', students exempt from one course read as one line, whatever else they are exempt from", () => {
  // s1 exempt from 90-707, s2 from 90-707 and 90-711: the lines for 90-707 do not name where anyone moves, so they are one
  const read = ds({ exemptions: { s1: ["90-707"], s2: ["90-707", "90-711"] } });
  for (const rules of [{}, { [K_STATS]: "whole" }]) {
    const rows = exemptReadingRows(read, rules);
    assert.deepEqual(rows.map((r) => [r.course, r.count]), [["90-707", 2], ["90-711", 1]]);
    const lines = rows.map((r) => exemptReadLine(r));
    assert.equal(new Set(lines).size, lines.length, "no line printed twice");
    assert.match(lines[0], /^2 students exempt from 90-707/);
  }
  // "Just the named course": the lines name where each moves, so the two students are told apart
  const first = exemptReadingRows(read, { [K_STATS]: "first_only" });
  assert.deepEqual(first.map((r) => [r.course, r.count, r.others]), [["90-707", 1, ["90-711", "90-777"]], ["90-707", 1, ["90-777"]], ["90-711", 1, ["90-777"]]]);
  assert.equal(new Set(first.map(exemptReadRowKey)).size, first.length);
});

test("review (2026-11-21): a course two cells of one program list is read under each cell's own answer; the headline counts it once", () => {
  const PY1 = { id: "py1", courses: ["90-812", "95-888"], programs: ["MSISPM"] };
  const PY2 = { id: "py2", courses: ["90-819", "95-888"], programs: ["MSISPM"] };
  const two = {
    programs: [{ name: "MSISPM", coreCourses: ["90-812", "90-819", "95-888"] }],
    students: [{ andrewId: "x1", program: "MSISPM" }],
    exemptions: { x1: ["95-888"] },
    placements: {},
    placementGroups: [PY1, PY2],
  };
  const rows = exemptReadingRows(two, { "MSISPM|90-812;95-888": "whole", "MSISPM|90-819;95-888": "first_only" });
  assert.deepEqual(rows.map((r) => [r.key, r.rule]), [["MSISPM|90-812;95-888", "whole"], ["MSISPM|90-819;95-888", "first_only"]]);
  assert.match(exemptReadLine(rows[0]), /\(90-812; 95-888\): all of them\. No course from this requirement\./);
  assert.match(exemptReadLine(rows[1]), /\(90-819; 95-888\): just the named course\. Moved to 90-819\./);
  assert.equal(exemptReadCount(two), 1);
  assert.equal(exemptReadHeadline(rows, exemptReadCount(two)), "1 exemption read. How each is applied:");
});
