// node --test src/lib/unmet-requirement.test.mjs — review, 2026-11-22 (QUESTIONS.md, questions 4 and 5). An either-or
// cell could end a build with no course AND no Needs attention row. Mark final then refused the version ("neither
// placed nor listed"), and nothing on the pages showed what was missing. The build's last step
// (scheduler/engine.py _list_unmet) now lists every such requirement, read the way this gate reads it
// (models.Dataset.requirements, the twin of final-check.ts requirementsOf). It places nothing: which course such a
// student should get is still open, and the row is a stopgap equal to choice B of both questions.
// Round 2: the row states facts only. Its first words named a hand change ("A person can add X in Review", "To switch,
// drop H and add X") that Review could refuse; now it says what is not met, which courses meet it and what is known
// for certain about why the build added none. The two known limits were pinned here too, on the gate's own answer
// (round 4 ends both, below).
// Round 3: the same through the Build pages' own steps (the last test). A page releases a clashing Master letter and
// rewrites the row that comes back; one Needs attention line then showed one student's words for another, and the
// stored row named a section Review refuses.
// Round 4: every row keeps its whole reason (the engine no longer cuts the rows of one course to their first sentence;
// Needs attention keeps rows whose words differ on lines of their own). And the two known limits are gone: a saved
// hand change reads the student as Mark final does (overrides.reconcile_requirements, advisor-scope.ts
// reconcileRequirements), so a switch lists the cell it left with nothing, and a row goes once its cell is met.
// ONE case per question through both languages, so the engine's rows and the gate's count can only change together:
// Python's ops (webapi.dispatch) build and change the term, final-check.ts reads the answer. Synthetic ids only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { finalCheck, finalRefusal, missingRequiredDetail } = await import("./final-check.ts");
const { camelKeys, snakeKeys } = await import("./wire-keys.ts");
const { isSeatReason } = await import("./reason-now.ts");
const { lockedStart } = await import("./build-schedule-seed.ts");
const { lockedOutcome } = await import("./build-schedule.ts");
const { groupProblems, isProblemId } = await import("./problems.ts");
const { applyChange, checkChangeRequest } = await import("./advisor-scope.ts");

const python = existsSync(".venv/bin/python") ? ".venv/bin/python" : existsSync(".venv/Scripts/python.exe") ? ".venv/Scripts/python.exe" : "python";
// an op's answer, or {refused: its words} when the op refuses the body (a 400 in the app)
const OP = [
  "import json, sys",
  "from scheduler.webapi import PayloadError, dispatch",
  "try:",
  "    print(json.dumps(dispatch(json.load(sys.stdin))))",
  "except PayloadError as exc:",
  "    print(json.dumps({'refused': str(exc)}))",
].join("\n");
function op(body) {
  const out = spawnSync(python, ["-c", OP], { input: JSON.stringify(snakeKeys(body)), encoding: "utf8", env: { ...process.env, PYTHONUTF8: "1" }, maxBuffer: 1 << 26 });
  assert.equal(out.status, 0, out.stderr);
  return camelKeys(JSON.parse(out.stdout));
}
/** The build, as the app gets it back: the op's answer with camelCase keys. */
const build = (dataset, assignments = []) => op({ op: "schedule", dataset, settings: {}, locks: "keep", assignments, unplaced: [] });
/** Review's move op on a version: add or move `course` to section `to` (null: drop), `alsoDrop` for a switch. */
const move = (dataset, version, course, to, alsoDrop) =>
  op({ op: "apply_move", dataset, settings: {}, programs: [], assignments: version.assignments, unplaced: version.unplaced, andrewId: "s1", course, to, ...(alsoDrop ? { alsoDrop } : {}) });

/** One section per course, each on its own day and time, 40 seats. */
const sec = (course, days, start) => ({ course, section: "A", title: course, units: 12, mini: "F", meetings: [{ days, start, end: start + 80 }], capacity: 40, enrolled: 0 });
const term = (coreCourses, sections, extra) => ({
  v: 1,
  sections,
  students: [{ andrewId: "s1", program: "MSISPM", name: "" }],
  programs: [{ name: "MSISPM", coreCourses, coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
  exemptions: {},
  placements: {},
  placementGroups: [],
  softConstraints: [],
  ...extra,
});
const held = (r) => r.assignments.map((a) => a[1]).sort();
const FIXED_FIX = { kind: "none", text: "Left for a person. The build adds no course for this requirement." };
/** overrides.NO_MOVE_FIX: the plain fix (a held row's course is one Review refuses the student). */
const NO_MOVE = { kind: "none", text: "No single move frees a section", alternates: [] };
// round 4: the fix on the row a saved hand change writes (webapi.UNMET_SAVED_FIX)
const SAVED_FIX = { kind: "none", text: "Left for a person. The saved change added no course for this requirement." };
// what no row may hold: a hand change named as possible
const ADVICE = ["A person can", "can add", "To switch", "drop ", "in Review", "so a person decides"];
const noAdvice = (text) => assert.ok(!ADVICE.some((w) => text.includes(w)), text);

// question 4: three cells, two with the same first course; exempt from 90-711 under "Just the named course", so the
// second cell leaves 90-819, which also meets the first: 90-713 is held back, and nothing was asked for the third cell
const question4 = () =>
  term(
    ["90-713", "90-812", "90-819", "90-711", "94-700"],
    [sec("90-711", "M", 480), sec("90-713", "T", 480), sec("90-812", "W", 480), sec("90-819", "R", 480), sec("94-700", "M", 600)],
    {
      exemptions: { s1: ["90-711"] },
      placements: { s1: { "course_90-711": "EXEMPT" } },
      placementGroups: [
        { id: "g1", courses: ["90-713", "90-812", "90-819"], programs: ["MSISPM"] },
        { id: "g2", courses: ["90-711", "90-819"], programs: ["MSISPM"] },
        { id: "g3", courses: ["90-713", "90-812"], programs: ["MSISPM"] },
      ],
      exemptRules: { "MSISPM|90-711;90-819": "first_only" },
    },
  );
const Q4_ROW = ["s1", "90-713", "requirement not met: this student still needs 90-713 or 90-812, and the build added no course for it. 90-713 and 90-812 are alternatives to 90-819, which the student already takes, so each would be a second course of one requirement."];

// question 5: (90-812; 95-888) undecided and (90-819; 95-888) "Either: fill by seats". 95-888 A meets with `other` A,
// and the office locked the student into both
const question5 = (other = "94-700", blocked = false) =>
  term(["90-812", "90-819", "95-888", "94-700"], [sec("90-812", blocked ? "M" : "T", blocked ? 600 : 480), sec("90-819", "R", 480), sec("95-888", "M", 600), sec("94-700", other === "94-700" ? "M" : "W", 600), ...(other === "94-700" ? [] : [sec(other, "M", 600)])], {
    placements: { s1: { py2: "ANY" } },
    placementGroups: [
      { id: "py1", courses: ["90-812", "95-888"], programs: ["MSISPM"] },
      { id: "py2", courses: ["90-819", "95-888"], programs: ["MSISPM"] },
    ],
  });
const Q5_ROW = ["s1", "90-812", "requirement not met: this student still needs 90-812 or 95-888, and the build added no course for it. 95-888 is an alternative to 90-819, which the student already takes, so it would be a second course of one requirement. The student's locked 95-888 row met this requirement, but it clashed with another locked row, was left to the scheduler and was not placed again."];

test("question 4: the third cell's row comes from the build, and Mark final counts it instead of refusing", () => {
  const ds = question4();
  const r = build(ds);
  assert.deepEqual(held(r), ["90-819", "94-700"], "nothing is placed for the third cell");
  assert.deepEqual(r.unplaced, [Q4_ROW]);
  noAdvice(Q4_ROW[2]);
  assert.deepEqual(r.suggestFix, [FIXED_FIX]);
  noAdvice(FIXED_FIX.text);
  assert.equal(isSeatReason(r.unplaced[0][2]), false, "shown as the build wrote it, never worked out again from the seats");
  // the gate: the row lists the third cell, so nothing is missing; one request is counted as unplaced
  const check = finalCheck(ds, [], r.assignments, r.unplaced);
  assert.deepEqual([check.missing, check.unplaced, check.stopped, check.secondAlternative.length], [0, 1, 0, 0]);
  assert.equal(finalRefusal(check), "");
  // what the build returned before: the same placements and no row, which Mark final refused
  assert.deepEqual(missingRequiredDetail(ds, [], r.assignments, []), { count: 1, examples: ["s1 90-713 or 90-812"] });
  assert.equal(
    finalRefusal(finalCheck(ds, [], r.assignments, [])),
    "1 required course(s) are neither placed nor listed as unplaced (e.g. s1 90-713 or 90-812); re-run before marking it final.",
  );
});

// round 4: the row the saved switch writes for the second cell (engine.unmet_saved_reason, advisor-scope.ts
// unmetSavedReason): facts true when the change was saved, and no advice
const Q4_SWITCHED = ["s1", "90-819", "requirement not met: this student still needs 90-819, and had no course for it when a change was saved. 90-819 is an alternative to 90-713, which the student already takes, so it would be a second course of one requirement."];

test("question 4: Review refuses the add, and the switch it names now lists the second cell, so Mark final lets the version through", () => {
  const ds = question4();
  const r = build(ds);
  // each course of the third cell is a second course of the first: what the row says, and what Review enforces
  for (const course of ["90-713", "90-812"]) {
    assert.match(move(ds, r, course, `${course} A`).refused, /90-713, 90-812 and 90-819 are one requirement, so a student takes one of them, not two/);
  }
  // the switch is saved and the third cell's row goes with it; 90-819 was the second cell's course too, and that cell
  // now has a row of its own (it had none before round 4, and Mark final refused the version)
  const switched = move(ds, r, "90-713", "90-713 A", "90-819");
  assert.deepEqual([held(switched), switched.unplaced], [["90-713", "94-700"], [Q4_SWITCHED]]);
  assert.deepEqual(switched.suggestFix, [SAVED_FIX]);
  noAdvice(Q4_SWITCHED[2]);
  noAdvice(SAVED_FIX.text);
  const check = finalCheck(ds, [], switched.assignments, switched.unplaced);
  assert.deepEqual([check.missing, check.unplaced, check.secondAlternative.length], [0, 1, 0]);
  assert.equal(finalRefusal(check), "");
  assert.equal(finalRefusal(finalCheck(ds, [], switched.assignments, [])), "1 required course(s) are neither placed nor listed as unplaced (e.g. s1 90-819); re-run before marking it final.", "without the row");
  // the same switch on the server's own path (an approved request or an advisor's edit: edits.ts applyCheckedChange)
  // gives the same rows: the check, then applyChange with the run's dataset
  const req = { student: "s1", course: "90-819", to: "90-713 A" };
  const c = checkChangeRequest(ds, r.assignments, r.unplaced, req);
  assert.equal(c.ok, true, c.reason);
  const served = applyChange(r.assignments, r.unplaced, { ...req, toCourse: c.toCourse }, ds);
  assert.deepEqual([served.assignments.map((a) => a[1]).sort(), served.unplaced], [["90-713", "94-700"], [Q4_SWITCHED]]);
  // without the dataset applyChange is what it was (no row), so the callers that pass none are unchanged
  assert.deepEqual(applyChange(r.assignments, r.unplaced, { ...req, toCourse: c.toCourse }).unplaced, []);
  // building again from that version gives question 4's own answer back, row and all
  const again = build(ds, switched.assignments);
  assert.deepEqual([held(again), again.unplaced], [["90-819", "94-700"], [Q4_ROW]]);
});

test("question 5: the build places the fallback after a lock is released, or lists it when blocked", () => {
  const ds = question5();
  const locks = [["s1", "95-888", "95-888 A", true], ["s1", "94-700", "94-700 A", true]];
  const r = build(ds, locks);
  assert.deepEqual([held(r), r.unplaced], [["90-812", "90-819", "94-700"], []]);
  assert.equal(finalRefusal(finalCheck(ds, [], r.assignments, r.unplaced)), "");

  // The Build pages can also unlock the clashing row before calling the engine.
  const pages = build(ds, [["s1", "95-888", "95-888 A", false], locks[1]]);
  assert.deepEqual([held(pages), pages.unplaced], [held(r), r.unplaced]);

  const blocked = question5("94-700", true);
  const unresolved = build(blocked, locks);
  assert.deepEqual([held(unresolved), unresolved.unplaced], [["90-819", "94-700"], [Q5_ROW]]);
  noAdvice(unresolved.unplaced[0][2]);
  assert.deepEqual(unresolved.suggestFix, [FIXED_FIX]);
  const check = finalCheck(blocked, [], unresolved.assignments, unresolved.unplaced);
  assert.deepEqual([check.missing, check.unplaced], [0, 1]);
  assert.equal(finalRefusal(check), "");
  assert.equal(missingRequiredDetail(blocked, [], unresolved.assignments, []).count, 1);
});

test("round 4: the row goes once a person meets its cell with another course", () => {
  // question 5 with the clash on a class the program does not require (95-703 A, at the time of 95-888 A), so dropping
  // it by hand lists nothing
  const ds = question5("95-703", true);
  const r = build(ds, [["s1", "95-888", "95-888 A", true], ["s1", "95-703", "95-703 A", true]]);
  assert.deepEqual([held(r), r.unplaced], [["90-819", "94-700", "95-703"], [Q5_ROW]]);
  // the person frees the slot and switches 90-819 for 95-888, which meets BOTH cells
  const freed = move(ds, r, "95-703", null);
  assert.deepEqual(freed.unplaced, [Q5_ROW], "the requirement is still not met: the row stays");
  const met = move(ds, freed, "95-888", "95-888 A", "90-819");
  assert.deepEqual(held(met), ["94-700", "95-888"]);
  // the row under 90-812 went with the change: its cell is met by 95-888 (before round 4 it stayed until the next build,
  // and adding 90-812 to clear it was refused as a second course)
  assert.deepEqual(met.unplaced, []);
  const check = finalCheck(ds, [], met.assignments, met.unplaced);
  assert.deepEqual([check.missing, check.unplaced, check.secondAlternative.length], [0, 0, 0]);
  assert.equal(finalRefusal(check), "");
  // the next build writes no row either
  const rebuilt = build(ds, met.assignments);
  assert.deepEqual(rebuilt.unplaced, []);
  assert.equal(finalRefusal(finalCheck(ds, [], rebuilt.assignments, rebuilt.unplaced)), "");
});

test("round 3, the Build pages' path: a released Master letter gives lines true of every student under them, and round 8: it is a request of its own course, with the clash in front and no section Review refuses", () => {
  // Question 4's shape with one more course in the spread: (90-713; 90-812; 90-819; 95-888) undecided, (90-711; 90-819;
  // 95-888) with both students exempt from 90-711 under "Just the named course", and (90-713; 90-812) undecided with
  // the same first course as the first cell. The Master sheet has both students in 90-713 A and in 94-700 A, which
  // meet at the same time, so the page releases 90-713 A for both before the build (lockedStart).
  const at = (course, section, days, start) => ({ ...sec(course, days, start), section });
  const dataset = {
    ...term(["90-713", "90-812", "90-819", "95-888", "90-711", "94-700"], [
      at("90-711", "A", "M", 480), at("90-713", "A", "T", 480), at("90-713", "B", "W", 480), at("90-812", "A", "R", 480),
      at("90-819", "A", "M", 600), at("95-888", "A", "W", 600), at("94-700", "A", "T", 480),
    ]),
    students: [{ andrewId: "s1", program: "MSISPM", name: "" }, { andrewId: "s2", program: "MSISPM", name: "" }],
    exemptions: { s1: ["90-711"], s2: ["90-711"] },
    placements: { s1: { "course_90-711": "EXEMPT" }, s2: { "course_90-711": "EXEMPT" } },
    placementGroups: [
      { id: "g1", courses: ["90-713", "90-812", "90-819", "95-888"], programs: ["MSISPM"] },
      { id: "g2", courses: ["90-711", "90-819", "95-888"], programs: ["MSISPM"] },
      { id: "g3", courses: ["90-713", "90-812"], programs: ["MSISPM"] },
    ],
    exemptRules: { "MSISPM|90-711;90-819;95-888": "first_only" },
  };
  const seed = { rows: [["s1", "90-713", "90-713 A"], ["s1", "94-700", "94-700 A"], ["s2", "90-713", "90-713 A"], ["s2", "94-700", "94-700 A"]] };

  // 1. the page's own start: the clashing 90-713 A is released for both, and (round 8) goes to the engine still locked:
  //    the engine releases it by the same rule and asks for it as a request of its own course. Sent unlocked, as before
  //    round 8, it was an ordinary row to the engine, which gave the third cell a row under 90-713 and nothing for the
  //    office's own letter
  const start = lockedStart({ seed, head: null, keepLocks: true, dataset, programs: [] });
  assert.deepEqual(start.released.map((r) => [r.andrewId, r.from, r.clashWith]), [["s1", "90-713 A", "94-700 A"], ["s2", "90-713 A", "94-700 A"]]);
  assert.deepEqual(start.assignments.map((a) => a[3]), [true, true, true, true]);
  // the page's line of sections for each of them before the build names 90-713 B, a section Review refuses below
  assert.ok(start.released.every((r) => /^Sections of 90-713 that fit this student's week: A → B /.test(r.alternates)), start.released[0].alternates);

  // 2. the engine: the spread gives s1 90-819 and s2 95-888, both in the first cell with 90-713, so the released 90-713
  //    is not added (never two courses of one cell): its row says which course of that cell the files give. The third
  //    cell, which that row is not about, gets its own row under 90-812, and says the locked 90-713 row met it
  const result = op({ op: "schedule", dataset, settings: { placeTba: true }, locks: "keep", programs: [], assignments: start.assignments, unplaced: [], masterSeed: seed.rows });
  const week = (aid) => result.assignments.filter((a) => a[0] === aid).map((a) => a[1]).sort();
  assert.deepEqual([week("s1"), week("s2")], [["90-819", "94-700"], ["94-700", "95-888"]]);
  const given = (h) => `already has an alternative: the files give this student ${h} in the same requirement, so the locked 90-713 row (left to the scheduler for a clash) was not added: a student takes one of them. To switch, drop ${h} and add 90-713 in Review.`;
  const FIRST = "requirement not met: this student still needs 90-713 or 90-812, and the build added no course for it.";
  const words = (h) => `${FIRST} 90-713 and 90-812 are alternatives to ${h}, which the student already takes, so each would be a second course of one requirement. The student's locked 90-713 row met this requirement, but it clashed with another locked row, was left to the scheduler and was not placed again.`;
  assert.deepEqual(result.unplaced, [["s1", "90-713", given("90-819")], ["s2", "90-713", given("95-888")], ["s1", "90-812", words("90-819")], ["s2", "90-812", words("95-888")]]);
  assert.deepEqual(result.suggestFix, [NO_MOVE, NO_MOVE, FIXED_FIX, FIXED_FIX]);

  // 3. the page after the engine answered (lockedOutcome, which calls markReleasedUnplaced): the clash goes in front of
  //    the released letter's row, and nothing after it: Review refuses every section of 90-713 for both (a second course
  //    of the first cell), so no sentence names one. No warning says a section is named, and the engine's own line about
  //    the locks it released is not shown beside the page's
  const outcome = lockedOutcome(start, result, dataset);
  const CLASH = "90-713 A from the Master sheet clashed with 94-700 A (both meet T 8:00 AM–9:20 AM) and was not kept; ";
  const stored = (h) => CLASH + given(h);
  assert.deepEqual(result.unplaced, [["s1", "90-713", stored("90-819")], ["s2", "90-713", stored("95-888")], ["s1", "90-812", words("90-819")], ["s2", "90-812", words("95-888")]]);
  for (const h of ["90-819", "95-888"]) {
    assert.doesNotMatch(stored(h), /Sections of|fit this student's week|90-713 B|move one of the clashing courses/);
    noAdvice(words(h));
  }
  assert.ok(outcome.warnings.includes("2 students: 90-713 A was left to the scheduler instead of locked because it clashed with 94-700 A (both meet T 8:00 AM–9:20 AM)"), outcome.warnings.join("\n"));
  assert.ok(outcome.warnings.every((w) => !/sections that fit named/.test(w)), outcome.warnings.join("\n"));
  assert.ok(result.warnings.every((w) => !/locked placement\(s\) met another locked placement/.test(w)), result.warnings.join("\n"));

  // 4. Needs attention: every line shows, for each student under it, that student's own stored words
  const report = op({ op: "report", dataset, settings: { placeTba: true }, assignments: result.assignments, unplaced: result.unplaced });
  assert.deepEqual(report.suggestFix, [NO_MOVE, NO_MOVE, FIXED_FIX, FIXED_FIX], "the fixes, also with the clash in front of the words");
  const lines = groupProblems({ dataset, assignments: result.assignments, unplaced: result.unplaced, suggestFix: report.suggestFix }).filter((g) => g.kind === "unplaced");
  const own = new Map();
  for (const [aid, , reason] of result.unplaced) own.set(aid, (own.get(aid) ?? new Set()).add(reason));
  for (const g of lines) {
    assert.ok(isProblemId(g.id), g.id);
    for (const st of g.students) assert.ok(own.get(st.andrewId).has(g.columns[1]), `the line for ${st.andrewId} shows another student's words`);
  }
  // four lines, one per student and row, each with that student's own whole words; four ids
  assert.deepEqual(lines.map((g) => [g.students.map((st) => st.andrewId), g.columns[1], g.columns[2]]).sort(), [
    [["s1"], stored("90-819"), "—"], [["s1"], words("90-819"), "—"], [["s2"], stored("95-888"), "—"], [["s2"], words("95-888"), "—"],
  ].sort());
  assert.equal(new Set(lines.map((g) => g.id)).size, 4);

  // 5. Review agrees with what the rows say and with what they leave out: every section of 90-713 is refused for both
  //    students as a second course, the section the page's own line of sections would have named included; the switch
  //    the held row names (drop the course of the cell the student takes, add 90-713) is one Review takes
  const add = (aid, to, alsoDrop) => op({ op: "apply_move", dataset, settings: { placeTba: true }, programs: [], assignments: result.assignments, unplaced: result.unplaced, andrewId: aid, course: "90-713", to, ...(alsoDrop ? { alsoDrop } : {}) });
  for (const [aid, has] of [["s1", "90-819"], ["s2", "95-888"]]) {
    for (const to of ["90-713 A", "90-713 B"]) {
      assert.ok(add(aid, to).refused.startsWith(`${aid} already takes ${has} (${has} A). 90-713, 90-812, 90-819 and 95-888 are one requirement, so a student takes one of them, not two.`), `${aid} ${to}`);
    }
    assert.equal(add(aid, "90-713 B", has).refused, undefined, `${aid}: the switch the row names is taken`);
  }
  // 6. Mark final counts four unplaced requests and nothing missing
  const check = finalCheck(dataset, [], result.assignments, result.unplaced);
  assert.deepEqual([check.missing, check.unplaced, finalRefusal(check)], [0, 4, ""]);

  // one student alone: the same rows, and still no section is named after the released letter's row
  const alone = { ...dataset, students: dataset.students.slice(0, 1), exemptions: { s1: ["90-711"] }, placements: { s1: dataset.placements.s1 } };
  const startAlone = lockedStart({ seed: { rows: seed.rows.slice(0, 2) }, head: null, keepLocks: true, dataset: alone, programs: [] });
  const one = op({ op: "schedule", dataset: alone, settings: { placeTba: true }, locks: "keep", programs: [], assignments: startAlone.assignments, unplaced: [] });
  lockedOutcome(startAlone, one, alone);
  assert.deepEqual(one.assignments.map((a) => a[1]).sort(), ["90-819", "94-700"]);
  assert.deepEqual(one.unplaced, [["s1", "90-713", stored("90-819")], ["s1", "90-812", words("90-819")]]);
});
