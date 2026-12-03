// node --test src/lib/minis-clash-sites.test.mjs — 2026-11-05 (the owner's rule on minis) at every TypeScript site
// that reads a time clash or a day's span: two sections in different halves of the semester (A3 / A4, mini 1 / mini 2)
// at the same clock time never clash; a full-semester section clashes with either half; the mini code "F" is the
// full semester, never Friday; and a long day is read inside one half. The sites: final-check (the server's gates,
// the Dashboard, Review, Ask, the advisor routes), results/logic (Results, Review, Grid: its own copy, plus the long-day
// reader), problems (the conflict table), advisor-scope (an advisor's targets and requests), ask-plan (an Ask move),
// build-schedule-seed (the Master letters kept at a first build) and over-max (a room pooled per half). The engine's
// own sites are tests/test_minis_and_alternates.py; clash-parity.test.mjs pins the rule itself on all three copies.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const fc = await import("./final-check.ts");
const logic = await import("../app/(app)/results/logic.ts");
const { describeOverlap, groupProblems } = await import("./problems.ts");
const { changeTargets, checkChangeRequest } = await import("./advisor-scope.ts");
const { expandAskIntents } = await import("./ask-plan.ts");
const { seedFromMaster } = await import("./build-schedule-seed.ts");
const { sectionGroupLoads } = await import("./over-max.ts");

const M = (days, start, end) => ({ days, start, end });
const AM = [570, 650]; // 9:30–10:50
const EVE = [1020, 1100]; // 5:00–6:20
const sec = (course, section, mini, meetings, extra = {}) => ({ course, section, title: "", units: mini === "F" ? 12 : 6, mini, meetings, capacity: 20, enrolled: 0, ...extra });

const A3 = sec("95-873", "A3", "1", [M("MW", ...AM)]); // first half
const A4 = sec("95-873", "A4", "2", [M("MW", ...AM)]); // second half, same clock
const C = sec("95-873", "C", "F", [M("MW", ...AM)]); // full semester, same clock
const B = sec("95-873", "B", "F", [M("TR", ...AM)]);
const X4 = sec("90-711", "A4", "2", [M("MW", ...AM)]); // a second-half course at that clock
const X_F = sec("90-711", "F", "F", [M("R", ...AM)]); // section letter "F", full semester, meets Thursdays
const Y_F = sec("93-801", "F", "F", [M("R", 600, 680)]); // ditto: two "F" sections on a Thursday clash
const EVE2 = sec("90-711", "E2", "2", [M("MW", ...EVE)]); // a second-half evening
const EVE_FULL = sec("90-711", "E", "F", [M("MW", ...EVE)]);
const ds = {
  v: 1,
  sections: [A3, A4, C, B, X4, X_F, Y_F, EVE2, EVE_FULL],
  students: [{ andrewId: "s0", program: "P" }, { andrewId: "s1", program: "P" }],
  programs: [{ name: "P", coreCourses: ["95-873", "90-711", "93-801"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
  exemptions: {},
};
const key = (s) => `${s.course} ${s.section}`;
const halves = [["s0", "95-873", key(A3), false], ["s0", "90-711", key(X4), false]];
const full = [["s0", "95-873", key(C), false], ["s0", "90-711", key(X4), false]];
const fridays = [["s1", "90-711", key(X_F), false], ["s1", "93-801", key(Y_F), false]];

test("final-check: the two halves at one clock time are no conflict; the full section is; a section lettered F is not Friday", () => {
  assert.equal(fc.clash(A3, A4), false);
  assert.equal(fc.clash(A3, X4), false);
  assert.equal(fc.clash(C, A3), true);
  assert.equal(fc.clash(C, A4), true);
  assert.deepEqual(fc.hardConflicts(ds, halves), []);
  assert.deepEqual(fc.hardConflicts(ds, full), [["s0", "90-711 A4", "95-873 C"]]);
  assert.deepEqual(fc.fridayOverlaps(ds, [...halves, ...full]), []);
  assert.deepEqual(fc.newConflicts(ds, halves, full), [["s0", "90-711 A4", "95-873 C"]]);
  assert.deepEqual(fc.newConflicts(ds, full, halves), [], "moving to the other half resolves it");
  assert.deepEqual(fc.hardConflicts(ds, fridays), [["s1", "90-711 F", "93-801 F"]], "the letter F is a section, the mini F the full semester");
  assert.equal(fc.finalCheck(ds, [], halves, []).conflicts, 0);
  assert.equal(fc.finalCheck(ds, [], full, []).conflicts, 1);
});

test("results/logic (Results, Review, Grid): the same answers, and a long day is read inside one half", () => {
  assert.equal(logic.clash(A3, A4), false);
  assert.equal(logic.clash(C, A4), true);
  assert.deepEqual(logic.clashes([A3, X4, B]), []);
  assert.equal(logic.clashes([A4, X4]).length, 1, "the same half at one clock time is a clash");
  assert.deepEqual(logic.clashes([C, X4]).map(([a, b]) => [key(a), key(b)]), [["95-873 C", "90-711 A4"]]);
  assert.deepEqual(logic.flaggedConflicts(ds.sections, halves), []);
  assert.equal(logic.flaggedConflicts(ds.sections, full).length, 1);
  // a first-half morning and a second-half evening on the same days are never one long day
  assert.deepEqual(logic.longDayDetails([A3, EVE2], 480), []);
  assert.deepEqual(logic.longDayDetails([A3, EVE_FULL], 480).map((d) => [d.mini, d.day]), [["1", "M"], ["1", "W"]]);
  const rows = logic.localStudentRows(ds, [["s0", "95-873", key(A3), false], ["s0", "90-711", key(EVE2), false]], [], 480);
  assert.equal(rows.find((r) => r.andrewId === "s0").longDays, 0);
  assert.equal(rows.find((r) => r.andrewId === "s0").mini1Units, 6);
  assert.equal(rows.find((r) => r.andrewId === "s0").mini2Units, 6);
});

test("problems: no conflict group for the two halves; the full pair is one, with the real alternates on its row", () => {
  assert.equal(describeOverlap(A3, A4), "different minis: never at once");
  assert.equal(describeOverlap(C, A4), "mini 2 only: both meet MW 9:30 AM–10:50 AM");
  assert.deepEqual(groupProblems({ dataset: ds, assignments: halves, unplaced: [] }), []);
  const [g] = groupProblems({ dataset: ds, assignments: full, unplaced: [] });
  assert.equal(g.kind, "conflict");
  assert.equal(g.title, "90-711 A4 and 95-873 C");
  // 95-873 has more sections, so it is the side to move; A3 (first half) and B (TR) fit s0's week, A4 does not
  assert.equal(g.rows[0].fixHref, "/review#s0/95-873");
  assert.match(g.rows[0].note, /^Instead: 95-873 A3 \(mini 1 instead of the full semester, same days and time\), 95-873 B \(MW → TR\)$/);
});

test("advisor-scope: an advisor may ask for the other half at the same clock; the full section is a clash", () => {
  const { targets } = changeTargets(ds, halves, "s0", "95-873");
  const verdict = Object.fromEntries(targets.map((t) => [t.key, t.verdict]));
  assert.equal(verdict["95-873 A3"], "current");
  assert.equal(verdict["95-873 A4"], "conflict", "the same half as 90-711 A4");
  assert.equal(verdict["95-873 C"], "conflict", "the full semester covers that half");
  assert.equal(verdict["95-873 B"], "ok");
  const second = changeTargets(ds, [["s0", "95-873", key(A3), false], ["s0", "90-711", key(X_F), false]], "s0", "95-873");
  assert.equal(second.targets.find((t) => t.key === "95-873 A4").verdict, "ok", "the other half beside a Thursday course");
  assert.equal(checkChangeRequest(ds, [["s0", "95-873", key(C), false], ["s0", "90-711", key(X_F), false]], [], { student: "s0", course: "95-873", to: "95-873 A4" }).ok, true);
  assert.match(checkChangeRequest(ds, halves, [], { student: "s0", course: "95-873", to: "95-873 C" }).reason, /clashes with 90-711 A4/);
});

test("ask-plan: an Ask move to the other half goes through; to the full section it is skipped as a clash", () => {
  const scope = ds.students;
  const ok = expandAskIntents([{ kind: "move", andrewId: "s0", course: "95-873", to: "95-873 A4" }], ds, [["s0", "95-873", key(B), false], ["s0", "90-711", key(X_F), false]], [], scope, "v1");
  assert.deepEqual(ok.skipped, []);
  assert.equal(ok.rows.length, 1);
  assert.equal(ok.rows[0].to, "95-873 A4");
  const bad = expandAskIntents([{ kind: "move", andrewId: "s0", course: "95-873", to: "95-873 C" }], ds, halves, [], scope, "v1");
  assert.equal(bad.rows.length, 0);
  assert.equal(bad.skipped.length, 1);
  assert.match(bad.skipped[0].reason, /clash/);
});

test("build-schedule-seed: Master letters in the two halves at one clock are both kept; a full-semester clash releases one side", () => {
  const seed = (rows) => seedFromMaster({ rows }, null, ds);
  const kept = seed([["s0", "95-873", "95-873 A3"], ["s0", "90-711", "90-711 A4"]]);
  assert.equal(kept.kept, 2);
  assert.deepEqual(kept.released, []);
  const clashing = seed([["s0", "95-873", "95-873 C"], ["s0", "90-711", "90-711 A4"]]);
  assert.equal(clashing.kept, 1);
  assert.equal(clashing.released.length, 1);
  assert.equal(clashing.released[0].course, "95-873", "the course with more sections is left to the engine");
  assert.equal(clashing.released[0].overlap, "mini 2 only: both meet MW 9:30 AM–10:50 AM");
});

test("over-max: a room at one clock time is pooled inside a half (the two halves do not share seats; a full section shares with each)", () => {
  const room = (s, letter) => ({ ...s, section: letter, room: "HBH 1002", roomCapacity: 10, capacity: 10 });
  const sections = [room(A3, "R1"), room(A4, "R2"), room(C, "RF")];
  const loads = sectionGroupLoads(sections, []);
  assert.deepEqual(loads.get("95-873 R1").sharedWith, ["95-873 RF"], "the first half shares the room with the full section only");
  assert.deepEqual(loads.get("95-873 R2").sharedWith, ["95-873 RF"]);
  // the full section shares with each half in turn; the pool it reports is the half that binds (one partner)
  assert.equal(loads.get("95-873 RF").sharedWith.length, 1);
  assert.ok(["95-873 R1", "95-873 R2"].includes(loads.get("95-873 RF").sharedWith[0]));
});
