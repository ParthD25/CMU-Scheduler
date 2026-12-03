// node --test src/lib/reconcile-parity.test.mjs: round 4 (review, 2026-11-22). A hand change saved for one student
// leaves that student's requirement rows as Mark final reads them: Python's move op runs overrides.reconcile_requirements
// (Review's path), and the server's own path for one checked change runs its TS twin, advisor-scope.ts
// reconcileRequirements, through applyChange (edits.ts applyCheckedChange: an approved request, an advisor's edit, one
// Ask proposal). Two known limits went with it: a switch that met one cell left another cell the dropped course met
// with no course and no row (Mark final refused the version), and a row stayed after its cell was met by another
// course. One Python run makes random synthetic terms and random hand changes (tests/reconcile_cases.py: each term built
// through the schedule op, then six changes through the move op), and this file reads every one of them:
// 1. the TS twin, given exactly what the Python one was given, answers the same rows, byte for byte;
// 2. after every accepted change, final-check.ts (Mark final) finds nothing missing, no row of the student lists only
//    requirements they hold a course of, and every other student's rows are as they were; round 5: the TS twin
//    leaves the answer as it is, and every row the change added is a saved change's row with no search for its fix;
// 3. the server's save gate (store.ts checkEdit) takes every accepted change as the page sends it.
// Round 5 adds the directed cases of tests/test_exemption_edges.py with the same strings: a row true of the
// requirement it names stays, a false one goes, and the save gate tells them apart. Synthetic ids only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { reconcileRequirements, rowForMetRequirement, unmetSavedReason, UNMET_SAVED_END } = await import("./advisor-scope.ts");
const { finalCheck, requirementsOf } = await import("./final-check.ts");
const { camelKeys } = await import("./wire-keys.ts");
const { checkEdit } = await import("./store.ts");

const python = existsSync(".venv/bin/python") ? ".venv/bin/python" : existsSync(".venv/Scripts/python.exe") ? ".venv/Scripts/python.exe" : "python";
const SAVED_FIX = { kind: "none", text: "Left for a person. The saved change added no course for this requirement." };
// what no row may hold: a hand change named as possible (as unmet-requirement.test.mjs checks the build's rows)
const ADVICE = ["A person can", "can add", "To switch", "drop ", "in Review", "so a person decides"];

let memo = null;
/** Every hand change tried on the terms of seeds 0 to 249, one Python run (about 1,500 changes). */
function cases() {
  if (memo) return memo;
  const out = spawnSync(python, ["tests/reconcile_cases.py", "0", "250"], { encoding: "utf8", env: { ...process.env, PYTHONUTF8: "1" }, maxBuffer: 1 << 28 });
  assert.equal(out.status, 0, out.stderr);
  memo = out.stdout.trim().split("\n").map((line) => {
    const c = JSON.parse(line);
    return { ...c, ds: camelKeys(c.dataset) };
  });
  return memo;
}
const accepted = () => cases().filter((c) => c.after);

test("the TS twin answers the Python twin's rows on every input the move op gave it", () => {
  let changed = 0;
  for (const c of accepted()) {
    const r = c.reconciled;
    assert.deepEqual(reconcileRequirements(c.ds, r.assignments, r.given, r.andrew_id, r.place_tba), r.left, `seed ${c.seed} ${JSON.stringify(c.change)}`);
    if (JSON.stringify(r.given) !== JSON.stringify(r.left)) changed += 1;
  }
  // the run met the step doing something, both taking rows out and writing them, so the parity above is not empty
  const wrote = accepted().filter((c) => c.reconciled.left.some((u) => u[2].includes(UNMET_SAVED_END) && !c.reconciled.given.some((g) => g[2] === u[2]))).length;
  const took = accepted().filter((c) => c.reconciled.given.some((g) => !c.reconciled.left.some((u) => u[0] === g[0] && u[1] === g[1]))).length;
  assert.ok(accepted().length >= 700 && changed >= 100 && wrote >= 40 && took >= 50, JSON.stringify({ accepted: accepted().length, changed, wrote, took }));
});

test("after every accepted change Mark final finds nothing missing, no row of the student for a met requirement, and everyone else's rows as they were", () => {
  let switches = 0;
  let added = 0;
  for (const c of accepted()) {
    const aid = c.change.andrew_id;
    const where = `seed ${c.seed} ${JSON.stringify(c.change)}`;
    // Mark final's own count, over the whole version: every build starts at 0 and every change keeps it there
    assert.equal(finalCheck(c.ds, [], c.after.assignments, c.after.unplaced).missing, 0, where);
    // no row of the student lists only requirements they hold a course of (read here from requirementsOf itself)
    const program = c.ds.students.find((s) => s.andrewId === aid).program;
    const req = requirementsOf(c.ds, aid, program);
    const owed = [...req.definite.map((x) => [x]), ...req.groups.map((g) => g.courses)];
    const have = new Set(c.after.assignments.filter((a) => a[0] === aid).map((a) => a[1]));
    for (const u of c.after.unplaced.filter((x) => x[0] === aid)) {
      const holders = owed.filter((m) => m.includes(u[1]));
      assert.ok(!(holders.length && holders.every((m) => m.some((x) => have.has(x)))), `${where}: ${JSON.stringify(u)}`);
      assert.equal(rowForMetRequirement(c.ds, c.after.assignments, aid, u[1]), false, where);
    }
    // every other student's rows, byte for byte and in their order
    assert.deepEqual(c.after.unplaced.filter((u) => u[0] !== aid), c.before.unplaced.filter((u) => u[0] !== aid), where);
    // round 5: the TS twin leaves the answer as it is (every row of the student true, none under a course Review
    // refuses them, every requirement with no course named or listed), and every row the change added is a saved
    // change's "requirement not met" row with no search for its fix
    assert.deepEqual(reconcileRequirements(c.ds, c.after.assignments, c.after.unplaced, aid, c.reconciled.place_tba), c.after.unplaced, where);
    c.after.unplaced.forEach((u, i) => {
      if (u[0] !== aid || c.before.unplaced.some((b) => JSON.stringify(b) === JSON.stringify(u))) return;
      added += 1;
      assert.ok(u[2].includes(UNMET_SAVED_END), `${where}: ${JSON.stringify(u)}`);
      assert.deepEqual(c.suggest_fix[i], SAVED_FIX, where);
    });
    if (c.change.also_drop) switches += 1;
  }
  assert.ok(switches >= 150 && added >= 300, `${switches} switches, ${added} rows added`);
});

test("a row a saved change writes states facts only, ends its first sentence as the engine's twin does, and offers no search", () => {
  let saved = 0;
  for (const c of accepted()) {
    c.after.unplaced.forEach((u, i) => {
      if (!u[2].includes(UNMET_SAVED_END)) return;
      saved += 1;
      assert.ok(u[2].startsWith("requirement not met: this student still needs "), u[2]);
      assert.ok(!ADVICE.some((w) => u[2].includes(w)), u[2]);
      assert.deepEqual(c.suggest_fix[i], SAVED_FIX, u[2]);
    });
  }
  assert.ok(saved >= 50, `${saved} saved rows`);
  // the twins' words on their own (engine.unmet_saved_reason pins the same strings: tests/test_exemption_edges.py)
  assert.equal(unmetSavedReason(["10-001"]), "requirement not met: this student still needs 10-001, and had no course for it when a change was saved.");
  assert.equal(
    unmetSavedReason(["90-713", "90-812", "90-777"], [[["90-713", "90-812"], ["90-819"]], [["90-777"], ["90-711", "90-707"]]]),
    "requirement not met: this student still needs 90-713 or 90-812 or 90-777, and had no course for it when a change was saved. 90-713 and 90-812 are alternatives to 90-819, which the student already takes, so each would be a second course of one requirement. 90-777 is an alternative to 90-711 and 90-707, which the student already takes, so it would be a second course of one requirement.",
  );
});

test("the server's save gate takes every accepted change as Review sends it, and refuses a row of another student added or a row taken out that lists something missing", () => {
  const kindOf = (c) => (c.change.to === null ? "drop" : c.change.also_drop ? "swap" : c.before.assignments.some((a) => a[0] === c.change.andrew_id && a[1] === c.change.course) ? "move" : "add");
  let saved = 0;
  for (const c of accepted()) {
    const kind = kindOf(c);
    // a move onto the section the student already holds changes nothing, and the gate refuses it as no move
    if (kind === "move" && c.before.assignments.some((a) => a[0] === c.change.andrew_id && a[1] === c.change.course && a[2] === c.change.to)) continue;
    const edit = checkEdit(kind, c.before, c.change.andrew_id, c.change.course, c.after, c.change.also_drop ?? null, c.ds, c.reconciled.place_tba);
    assert.deepEqual(edit.unplaced, c.after.unplaced);
    saved += 1;
  }
  assert.ok(saved >= 500, `${saved} saved`);
  // the same gate refuses what the reconcile never does
  const status = (fn) => {
    try {
      fn();
      return 200;
    } catch (e) {
      return e.status;
    }
  };
  const one = accepted().find((c) => c.change.also_drop && c.after.unplaced.length && c.ds.students.length > 1 && c.after.unplaced.some((u) => u[0] === c.change.andrew_id));
  assert.ok(one, "a switch that leaves the student a row");
  const aid = one.change.andrew_id;
  const other = one.ds.students.find((s) => s.andrewId !== aid).andrewId;
  const gate = (after, ds = one.ds) => status(() => checkEdit("swap", one.before, aid, one.change.course, after, one.change.also_drop, ds));
  assert.equal(gate(one.after), 200);
  // a new row for another student
  assert.equal(gate({ ...one.after, unplaced: [...one.after.unplaced, [other, "90-799", "not ours"]] }), 400);
  // the student's own row taken out while it lists a requirement nothing meets (a row the change kept word for word,
  // of a course it neither names nor drops; round 7: a row of that course with other words is a new one, written
  // where the change took out a row that named a dropped section as its blocker)
  const kept = (c, u) => u[0] === c.change.andrew_id && u[1] !== c.change.course && u[1] !== c.change.also_drop && c.before.unplaced.some((b) => JSON.stringify(b) === JSON.stringify(u));
  const keeps = accepted().find((c) => c.after.unplaced.some((u) => kept(c, u)));
  assert.ok(keeps, "a change that keeps a row of the student");
  const row = keeps.after.unplaced.find((u) => kept(keeps, u));
  assert.equal(status(() => checkEdit(kindOf(keeps), keeps.before, keeps.change.andrew_id, keeps.change.course, { ...keeps.after, unplaced: keeps.after.unplaced.filter((u) => u !== row) }, keeps.change.also_drop ?? null, keeps.ds)), 400);
  // without the dataset (lock and unlock, which build their rows from the base) nothing is read as met
  const met = accepted().find((c) => c.reconciled.given.some((g) => g[0] === c.change.andrew_id && !c.reconciled.left.some((u) => u[0] === g[0] && u[1] === g[1]) && g[1] !== c.change.course && g[1] !== c.change.also_drop));
  assert.ok(met, "a change that took out a row of another course whose cell it met");
  assert.equal(status(() => checkEdit(kindOf(met), met.before, met.change.andrew_id, met.change.course, met.after, met.change.also_drop ?? null, met.ds)), 200);
  assert.equal(status(() => checkEdit(kindOf(met), met.before, met.change.andrew_id, met.change.course, met.after, met.change.also_drop ?? null, null)), 400);
});

// ---- round 5 (review, 2026-11-22): the directed cases of tests/test_exemption_edges.py, the same strings -------------
const { applyChange, reconcileTakesOut } = await import("./advisor-scope.ts");
const ONE_HELD = ", which the student already takes, so it would be a second course of one requirement.";
const saved = (courses) => `requirement not met: this student still needs ${courses}, and had no course for it when a change was saved.`;
const cell = (id, courses, program) => ({ id, courses, programs: [program] });

test("round 5: after a switch every requirement not met row is true of what it names, the save gate takes it, and refuses a true row taken out", () => {
  // question 4's cells and a fourth (90-713; 90-714); the build's row under 90-713 names the third cell
  const ds = {
    students: [{ andrewId: "s1", program: "MSISPM", name: "" }],
    programs: [{ name: "MSISPM", coreCourses: ["90-713", "90-812", "90-819", "90-711", "90-714", "94-700"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
    sections: [],
    exemptions: { s1: ["90-711"] },
    placements: { s1: { "course_90-711": "EXEMPT" } },
    placementGroups: [cell("g1", ["90-713", "90-812", "90-819"], "MSISPM"), cell("g2", ["90-711", "90-819"], "MSISPM"), cell("g3", ["90-713", "90-812"], "MSISPM"), cell("g4", ["90-713", "90-714"], "MSISPM")],
    exemptRules: { "MSISPM|90-711;90-819": "first_only" },
  };
  const built = {
    assignments: [["s1", "90-819", "90-819 A", false], ["s1", "94-700", "94-700 A", false]],
    unplaced: [["s1", "90-713", "requirement not met: this student still needs 90-713 or 90-812, and the build added no course for it. 90-713 and 90-812 are alternatives to 90-819, which the student already takes, so each would be a second course of one requirement."]],
  };
  const next = applyChange(built.assignments, built.unplaced, { student: "s1", course: "90-819", toCourse: "90-812", to: "90-812 A" }, ds);
  assert.deepEqual(next.unplaced, [
    ["s1", "90-819", `${saved("90-819")} 90-819 is an alternative to 90-812${ONE_HELD}`],
    ["s1", "90-714", `${saved("90-713 or 90-714")} 90-713 is an alternative to 90-812${ONE_HELD}`],
  ]);
  assert.equal(finalCheck(ds, [], next.assignments, next.unplaced).missing, 0);
  // the save gate takes the switch as applyChange (and Review's op) answer it: the false row goes with the reconcile
  assert.deepEqual(checkEdit("swap", built, "s1", "90-812", next, "90-819", ds).unplaced, next.unplaced);
  assert.equal(reconcileTakesOut(ds, next.assignments, "s1", built.unplaced[0]), true);
  // and refuses one of the true rows taken out (it names a requirement the student still has no course for): a move of
  // 94-700 that keeps every row is taken, the same move with the 90-714 row taken out is not
  assert.equal(reconcileTakesOut(ds, next.assignments, "s1", next.unplaced[1]), false);
  const moved = [...next.assignments.filter((a) => a[1] !== "94-700"), ["s1", "94-700", "94-700 B", false]];
  assert.deepEqual(checkEdit("move", next, "s1", "94-700", { assignments: moved, unplaced: next.unplaced }, null, ds).unplaced, next.unplaced);
  assert.throws(() => checkEdit("move", next, "s1", "94-700", { assignments: moved, unplaced: next.unplaced.slice(0, 1) }, null, ds), /may only change 94-700/);
});

test("round 5: reconcileTakesOut and reconcileRequirements on the Python test's rows, one by one", () => {
  const ds = {
    students: [{ andrewId: "s1", program: "MSPPM", name: "" }, { andrewId: "s2", program: "MSPPM", name: "" }],
    programs: [{ name: "MSPPM", coreCourses: ["90-707", "90-777", "90-710", "94-700"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
    sections: [],
    exemptions: {},
    placements: {},
    placementGroups: [cell("c1", ["90-707", "90-777"], "MSPPM"), cell("c2", ["90-777", "90-710"], "MSPPM")],
  };
  const head = "requirement not met: this student still needs 90-777 or 90-710, and the build added no course for it. 90-777 is an alternative to 90-707";
  const released = " The student's locked 90-710 row met this requirement, but it clashed with another locked row, was left to the scheduler and was not placed again.";
  const trueBuild = `90-710 A from the Master sheet clashed with 95-703 A (Mon 9:00) and was not kept; ${head}${ONE_HELD}${released}`;
  const STOPPED = "not placed: the build stopped at the time limit";
  const rows = {
    "search under a second course": ["90-777", "no seat: every section of 90-777 is full — A full (40 / 40)", true],
    "the time limit": ["94-700", STOPPED, false],
    "an elective": ["95-999", "an elective row nobody owes", false],
    "true, with more after": ["90-710", trueBuild, false],
    "held course no longer held": ["90-710", head.replace("90-707", "90-711") + ONE_HELD, true],
    "one alternative too many": ["90-710", `${head}${ONE_HELD} 90-710 is an alternative to 90-707${ONE_HELD}`, true],
    "a met requirement": ["90-707", saved("90-707 or 90-777"), true],
    "not the courses of one": ["90-710", saved("90-710"), true],
    "an older wording": ["90-710", "requirement not met: a person can add 90-710 in Review", true],
  };
  const assignments = [["s1", "90-707", "90-707 A", false]];
  for (const [why, [course, reason, out]] of Object.entries(rows)) assert.equal(reconcileTakesOut(ds, assignments, "s1", ["s1", course, reason]), out, why);
  assert.equal(reconcileTakesOut(ds, assignments, "nobody", ["nobody", "90-710", rows["an older wording"][1]]), false);
  const other = ["s2", "90-710", rows["held course no longer held"][1]];
  const given = [...Object.values(rows).map(([course, reason]) => ["s1", course, reason]), other];
  assert.deepEqual(reconcileRequirements(ds, assignments, given, "s1"), [["s1", "94-700", STOPPED], ["s1", "95-999", "an elective row nobody owes"], ["s1", "90-710", trueBuild], other]);
  const left = reconcileRequirements(ds, assignments, given.filter((u) => u[2] !== trueBuild), "s1");
  assert.deepEqual(left.at(-1), ["s1", "90-710", `${saved("90-777 or 90-710")} 90-777 is an alternative to 90-707${ONE_HELD}`]);
});

// ---- round 6 (review, 2026-11-22): tests/test_exemption_edges.py's held alternative rows, the same strings -----------
const { heldClaim } = await import("./advisor-scope.ts");
const HELD_ROW = "already has an alternative: 90-703 A, an alternative to 90-701 in the files, is already placed (locked), so 90-701 was not added: a student takes one of them. To switch, drop 90-703 A and add 90-701 in Review.";

test("a held alternative row survives unrelated edits and goes when its claim or advice stops being valid", () => {
  // s1 is locked in 90-703 A, which meets (90-703; 90-701); (90-701; 90-702) is undecided
  const ds = {
    students: [{ andrewId: "s1", program: "P", name: "" }],
    programs: [{ name: "P", coreCourses: ["90-701", "90-702", "90-703", "94-700"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
    sections: [
      sec8("90-701", "A", "M"), sec8("90-702", "A", "T"), sec8("90-703", "A", "W"),
      sec8("90-703", "B", "F"), sec8("94-700", "A", "R"), sec8("94-700", "B", "F"),
    ],
    exemptions: {},
    placements: {},
    placementGroups: [cell("c1", ["90-701", "90-702"], "P"), cell("c2", ["90-703", "90-701"], "P")],
  };
  const built = { assignments: [["s1", "90-703", "90-703 A", true], ["s1", "94-700", "94-700 A", false]], unplaced: [["s1", "90-701", HELD_ROW]] };
  // This edit leaves the placement and the suggested switch valid.
  const kept = applyChange(built.assignments, built.unplaced, { student: "s1", course: "94-700", toCourse: "94-700", to: "94-700 B" }, ds);
  assert.deepEqual(kept.unplaced, built.unplaced);
  assert.deepEqual(checkEdit("move", built, "s1", "94-700", kept, null, ds).unplaced, kept.unplaced);
  // the drop: the row goes and each cell gets the reconcile's row (as the move op answers it)
  const gone = built.assignments.filter((a) => a[1] !== "90-703");
  const dropped = reconcileRequirements(ds, gone, built.unplaced, "s1");
  assert.deepEqual(dropped, [["s1", "90-701", saved("90-701 or 90-702")], ["s1", "90-703", saved("90-703 or 90-701")]]);
  assert.equal(finalCheck(ds, [], gone, dropped).missing, 0);
  assert.deepEqual(checkEdit("drop", built, "s1", "90-703", { assignments: gone, unplaced: dropped }, null, ds).unplaced, dropped);
  // a move of 90-703 to B: the row named A, so it goes; its cell's row is under 90-702
  const moved = applyChange(built.assignments, built.unplaced, { student: "s1", course: "90-703", toCourse: "90-703", to: "90-703 B" }, ds);
  assert.deepEqual(moved.unplaced, [["s1", "90-702", `${saved("90-701 or 90-702")} 90-701 is an alternative to 90-703${ONE_HELD}`]]);
  assert.deepEqual(checkEdit("move", built, "s1", "90-703", moved, null, ds).unplaced, moved.unplaced);
  // The save gate refuses removal of the still-true row during an unrelated edit.
  const back94 = [kept.assignments.find((a) => a[1] === "90-703"), ["s1", "94-700", "94-700 A", true]];
  assert.throws(() => checkEdit("move", kept, "s1", "94-700", { assignments: back94, unplaced: [] }, null, ds), /may only change 94-700/);
  // heldClaim on the engine's three rows that say a student holds a section or course, with a Build page's clash first
  const fire = "already has an alternative: 90-703 A, an alternative to 90-701 in the files, is already placed (locked); add 90-701 by hand only if this student should take both";
  const given = "already has an alternative: the files give this student 90-703 in the same requirement, so the locked 90-701 row (left to the scheduler for a clash) was not added: a student takes one of them. To switch, drop 90-703 and add 90-701 in Review.";
  const front = "90-701 A from the Master sheet clashed with 94-700 A (M 8:00AM-9:20AM) and was not kept; ";
  const week = [["s1", "90-703", "90-703 A", true], ["s1", "94-700", "94-700 A", false]];
  for (const reason of [HELD_ROW, fire, `${front}${HELD_ROW}. 90-701: A has a seat`]) {
    assert.equal(heldClaim(week, "90-701", reason), true);
    assert.equal(heldClaim([["s1", "90-703", "90-703 A", false]], "90-701", reason), false);
    assert.equal(heldClaim([["s1", "90-703", "90-703 B", true]], "90-701", reason), false);
    assert.equal(heldClaim([["s1", "94-700", "94-700 A", false]], "90-701", reason), false);
    assert.equal(heldClaim(week, "90-702", reason), null);
  }
  for (const reason of [given, `${front}${given}`]) {
    assert.equal(heldClaim([["s1", "90-703", "90-703 B", false]], "90-701", reason), true);
    assert.equal(heldClaim([["s1", "94-700", "94-700 A", false]], "90-701", reason), false);
  }
  for (const reason of ["no seat: every section of 90-701 is full — A full (40 / 40), blocked by 90-703 A (locked)", saved("90-701 or 90-702"), "already has an alternative"]) {
    assert.equal(heldClaim(week, "90-701", reason), null);
  }
  // round 7: the build's words without the switch, and the fire limit's facts-only row, read the same way
  const noSwitch = HELD_ROW.replace(" To switch, drop 90-703 A and add 90-701 in Review.", "");
  const fireNow = "already has an alternative: 90-703 A, an alternative to 90-701 in the files, is already placed (locked), so the locked 90-701 row (taken out of a full room) was not added again: a student takes one of them.";
  for (const reason of [noSwitch, fireNow]) {
    assert.equal(heldClaim(week, "90-701", reason), true);
    assert.equal(heldClaim([["s1", "90-703", "90-703 B", true]], "90-701", reason), false);
  }
  assert.equal(heldClaim([["s1", "90-703", "90-703 B", false]], "90-701", given.replace(" To switch, drop 90-703 and add 90-701 in Review.", "")), true);
  // Facts remain while true. The older fire wording gives invalid advice and is removed.
  assert.deepEqual([HELD_ROW, fire, given].map((r) => reconcileTakesOut(ds, week, "s1", ["s1", "90-701", r])), [false, true, false]);
  const b = [["s1", "90-703", "90-703 B", true]];
  assert.deepEqual([HELD_ROW, fire, given].map((r) => reconcileTakesOut(ds, b, "s1", ["s1", "90-701", r])), [true, true, false]);
  assert.equal(reconcileTakesOut(ds, [], "s1", ["s1", "90-701", given]), true);
  // round 7: a true held row under a course no requirement holds (both cells waived for s1) stays while Review takes
  // its switch, and goes when it advises what Review refuses (tests/test_exemption_edges.py, the same cases). Round 8
  // (review, 2026-11-23): a row of a course no requirement owes is never taken out; the fire limit's old words say
  // instead what the engine writes for that request now (requestReason): the held row, with the switch Review takes
  const sec = (course, days) => ({ course, section: "A", title: course, units: 12, mini: "F", meetings: [{ days, start: 480, end: 560 }], capacity: 40, enrolled: 0 });
  const waived = { ...ds, sections: [sec("90-701", "M"), sec("90-702", "T"), sec("90-703", "W"), sec("94-700", "R")], placements: { s1: { c1: "EXEMPT", c2: "EXEMPT" } } };
  const held = [["s1", "90-703", "90-703 A", true], ["s1", "94-700", "94-700 A", false]];
  assert.deepEqual([HELD_ROW, given, fire].map((r) => reconcileTakesOut(waived, held, "s1", ["s1", "90-701", r])), [false, false, false]);
  assert.deepEqual(reconcileRequirements(waived, held, [HELD_ROW, given, fire].map((r) => ["s1", "90-701", r]), "s1").map((u) => u[2]), [HELD_ROW, given, HELD_ROW]);
  const third = {
    ...waived,
    sections: [...waived.sections, { ...sec("90-704", "T") }],
    programs: [{ ...ds.programs[0], coreCourses: ["90-701", "90-702", "90-703", "90-704", "94-700"] }],
    placements: { s1: { c1: "EXEMPT", c2: "EXEMPT", c3: "EXEMPT" } },
    placementGroups: [...ds.placementGroups, cell("c3", ["90-701", "90-704"], "P")],
  };
  const heldMore = [...held, ["s1", "90-704", "90-704 A", false]];
  // round 8: with 90-704 A held the switch too would be a second course: the rows stay, each the held row's facts, no
  // switch (round 7 took them out)
  assert.deepEqual([HELD_ROW, given, fire].map((r) => reconcileTakesOut(third, heldMore, "s1", ["s1", "90-701", r])), [false, false, false]);
  assert.deepEqual(reconcileRequirements(third, heldMore, [HELD_ROW, given, fire].map((r) => ["s1", "90-701", r]), "s1").map((u) => u[2]), [noSwitch, noSwitch, noSwitch]);
});


// ---- round 7 (review, 2026-11-22): tests/test_exemption_edges.py's round 7 cases, the same strings ----------------
const { namedBlockers, refusesCourse, switchRefused } = await import("./advisor-scope.ts");

test("round 7: namedBlockers reads every blocked-by list as the Python twin does", () => {
  const keys = ["90-701 A", "90-701 A1", "90-702 B", "94-700 C", "95-703 Z1"];
  const cases = [
    ["none of the 2 sections fit around this student's other courses — A blocked by 90-701 A; B blocked by 90-702 B (locked), 94-700 C", ["90-701 A", "90-702 B", "94-700 C"]],
    ["no seat: every section of 90-705 is full — A full (1 / 1), blocked by 90-701 A1 (an 'either' pick; 90-706, 90-707 don't fit either), 90-702 B; B full (2 / 2)", ["90-701 A1", "90-702 B"]],
    ["no seat for this student in 90-705 — A blocked by 90-701 A; B full (3 / 3), blocked by 95-703 Z1 (locked); the alternatives (90-701) don't fit either", ["90-701 A", "95-703 Z1"]],
    ["none of the 1 section fit around this student's other courses — A blocked by 94-700 C (not used by this build: Z1 is a Z section)", ["94-700 C"]],
    ["none of the 1 section fit around this student's other courses — A blocked by 90-701 A2, 90-702 B", []],
    ["90-701 A from the Master sheet clashed with 94-700 C (M 8:00AM) and was not kept; none of the 1 section fit around this student's other courses — A blocked by 90-702 B. No other section fits", ["94-700 C", "90-702 B"]],
    // round 8 (J7): a head's lock too, and never the engine's own sentence about a released lock
    ["the locked 90-701 A clashed with 90-702 B (both meet M 8:00 AM–9:20 AM) and was not kept; requirement not met: this student still needs 90-701, and the build added no course for it.", ["90-702 B"]],
    ["requirement not met: this student still needs 90-701, and the build added no course for it. The student's locked 90-701 row met this requirement, but it clashed with another locked row, was left to the scheduler and was not placed again.", []],
    ["no seat: every section of 90-705 is full — A full (40 / 40)", []],
    ["requirement not met: this student still needs 90-705, and the build added no course for it.", []],
  ];
  for (const [reason, want] of cases) assert.deepEqual(namedBlockers(keys, reason), want, reason);
});

test("round 7: a change takes out the student's row that names a section they no longer hold, keeps everyone else's, and the save gate agrees", () => {
  // s1 and s2 are locked in 90-705 B on Monday, when 90-701 A and 90-702 A meet; s1 swaps 90-705 B for 94-702 A
  const sec = (course, section, days) => ({ course, section, title: course, units: 12, mini: "F", meetings: [{ days, start: 480, end: 560 }], capacity: 40, enrolled: 0 });
  const ds = {
    students: [{ andrewId: "s1", program: "P", name: "" }, { andrewId: "s2", program: "P", name: "" }],
    programs: [{ name: "P", coreCourses: ["90-701", "90-702", "90-705"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
    sections: [sec("90-701", "A", "M"), sec("90-702", "A", "M"), sec("90-705", "B", "M"), sec("94-702", "A", "T")],
    exemptions: {},
    placements: {},
    placementGroups: [],
  };
  const clash = "none of the 1 section fit around this student's other courses — A blocked by 90-705 B (locked)";
  const built = {
    assignments: [["s1", "90-705", "90-705 B", true], ["s2", "90-705", "90-705 B", true]],
    unplaced: [["s1", "90-701", clash], ["s2", "90-701", clash], ["s2", "90-702", clash], ["s1", "90-702", clash]],
  };
  const next = applyChange(built.assignments, built.unplaced, { student: "s1", course: "90-705", toCourse: "94-702", to: "94-702 A" }, ds);
  assert.deepEqual(next.unplaced.filter((u) => u[0] === "s2"), built.unplaced.filter((u) => u[0] === "s2"));
  assert.deepEqual(next.unplaced.filter((u) => u[0] === "s1"), [["s1", "90-701", saved("90-701")], ["s1", "90-702", saved("90-702")], ["s1", "90-705", saved("90-705")]]);
  assert.equal(finalCheck(ds, [], next.assignments, next.unplaced).missing, 0);
  assert.deepEqual(checkEdit("swap", built, "s1", "94-702", next, "90-705", ds).unplaced, next.unplaced);
  assert.equal(reconcileTakesOut(ds, next.assignments, "s1", ["s1", "90-701", clash]), true);
  assert.equal(reconcileTakesOut(ds, built.assignments, "s1", ["s1", "90-701", clash]), false);
});

test("round 7: switchRefused and refusesCourse read a held row's advice as validator.switch_refused does", () => {
  // the review's held_switch case: 90-701 is an alternative to 90-703 in one cell and to 90-704 in another
  const sec = (course, days) => ({ course, section: "A", title: course, units: 12, mini: "F", meetings: [{ days, start: 480, end: 560 }], capacity: 40, enrolled: 0 });
  const ds = {
    students: [{ andrewId: "s1", program: "P", name: "" }],
    programs: [{ name: "P", coreCourses: ["90-701", "90-702", "90-703", "90-704", "94-700"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
    sections: [sec("90-701", "M"), sec("90-702", "T"), sec("90-703", "W"), sec("90-704", "R"), sec("94-700", "F")],
    exemptions: {},
    placements: {},
    placementGroups: [cell("c0", ["90-703", "90-701"], "P"), cell("c1", ["90-704", "90-701"], "P"), cell("c2", ["90-701", "90-702"], "P")],
  };
  const week = new Map([["90-703", "90-703 A"], ["90-704", "90-704 A"], ["94-700", "94-700 A"]]);
  assert.equal(switchRefused(ds, "s1", "90-701", week, "90-703"), true); // 90-704 is held: a second course
  assert.equal(switchRefused(ds, "s1", "90-701", new Map([["90-703", "90-703 A"], ["94-700", "94-700 A"]]), "90-703"), false);
  assert.equal(switchRefused(ds, "s1", "90-701", new Map([["90-703", "90-703 A"]]), null), true); // add on top of 90-703
  assert.equal(switchRefused(ds, "s1", "90-701", new Map([["90-703", "90-703 A"], ["95-999", "90-702 A"]]), "90-703"), false);
  // a clash Monday to Thursday with every section of the course, once the drop is made: refused (a Friday overlap is
  // allowed); a course with no section: refused
  const clashing = { ...ds, sections: [...ds.sections, sec("90-705", "M"), sec("90-706", "F")] };
  assert.equal(switchRefused(clashing, "s1", "90-701", new Map([["90-703", "90-703 A"], ["90-705", "90-705 A"]]), "90-703"), true);
  const friday = { ...clashing, sections: [...clashing.sections.filter((x) => x.course !== "90-701"), sec("90-701", "F")] };
  assert.equal(switchRefused(friday, "s1", "90-701", new Map([["90-703", "90-703 A"], ["90-706", "90-706 A"]]), "90-703"), false);
  assert.equal(switchRefused({ ...ds, sections: ds.sections.filter((x) => x.course !== "90-701") }, "s1", "90-701", new Map(), null), true);
  assert.equal(refusesCourse(ds, "s1", "90-701", new Set(["90-704"])), true);
  assert.equal(refusesCourse(ds, "s1", "90-701", new Set(["90-701", "90-704"])), false);
  assert.equal(refusesCourse({ ...ds, exemptions: { s1: ["90-701"] } }, "s1", "90-701", new Set()), true);
});

// ---- round 8 (review, 2026-11-23): tests/test_exemption_edges.py's round 8 cases, the same strings ----------------
const { fitLine, requestReason } = await import("./advisor-scope.ts");
/** tests/test_exemption_edges.py _r7_sec: one Monday-to-Thursday meeting at 8:00, 40 seats. */
const sec8 = (course, section, days, capacity = 40, enrolled = 0) => ({ course, section, title: course, units: 12, mini: "F", meetings: [{ days, start: 480, end: 560 }], capacity, enrolled });
const term8 = (sections, cores, students = ["s1"]) => ({
  students: students.map((andrewId) => ({ andrewId, program: "P", name: "" })),
  programs: [{ name: "P", coreCourses: cores, coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
  sections,
  exemptions: {},
  placements: {},
  placementGroups: [],
});

test("round 8: a change never drops a row of a course no requirement owes; it says the engine's words for the request now, and the save gate agrees", () => {
  // the review's elective_gone case: 95-800 is an elective the office locked, released for a clash with 94-700 A
  const ds = term8([sec8("90-701", "A", "R"), sec8("94-700", "A", "M"), sec8("95-800", "A", "M"), sec8("95-800", "B", "R"), sec8("90-702", "A", "T")], ["90-701", "94-700", "90-702"]);
  const clash = "none of the 2 sections fit around this student's other courses — A blocked by 94-700 A (locked); B blocked by 90-701 A";
  const built = { assignments: [["s1", "90-701", "90-701 A", false], ["s1", "90-702", "90-702 A", false], ["s1", "94-700", "94-700 A", true]], unplaced: [["s1", "95-800", clash]] };
  const assignments = built.assignments.filter((a) => a[1] !== "90-701");
  assert.equal(reconcileTakesOut(ds, assignments, "s1", built.unplaced[0]), false);
  const unplaced = reconcileRequirements(ds, assignments, built.unplaced, "s1");
  assert.deepEqual(unplaced, [["s1", "95-800", "section B is free now"], ["s1", "90-701", saved("90-701")]]);
  assert.deepEqual(checkEdit("drop", built, "s1", "90-701", { assignments, unplaced }, null, ds).unplaced, unplaced);
  // the save gate refuses the same drop with the elective's row taken out (round 7 took it out, and nothing listed it)
  assert.throws(() => checkEdit("drop", built, "s1", "90-701", { assignments, unplaced: [unplaced[1]] }, null, ds), /may only change 90-701/);
  // a change that leaves its words true keeps it word for word
  assert.deepEqual(reconcileRequirements(ds, [...built.assignments.slice(0, 1), ["s1", "90-702", "90-702 A", true], built.assignments[2]], built.unplaced, "s1"), built.unplaced);
  // the engine's words for the request on each week: free, blocked (a locked one says so), full
  assert.equal(requestReason(ds, assignments, "s1", "95-800"), "section B is free now");
  const full = { ...ds, sections: ds.sections.map((s) => (s.course === "95-800" && s.section === "B" ? { ...s, capacity: 1, enrolled: 1 } : s)) };
  assert.equal(requestReason(full, assignments, "s1", "95-800"), "no seat for this student in 95-800 — A blocked by 94-700 A (locked); B full (1 / 1)");
  assert.equal(requestReason(ds, assignments, "s1", "95-999"), "no sections offered this term");
});

test("round 8: a change reads a Build page's released row again: the clash's locked row as a blocker, and its sentence on the week now", () => {
  const ds = term8([sec8("90-713", "A", "T"), sec8("90-713", "B", "W"), sec8("94-700", "A", "T"), sec8("90-702", "A", "W"), sec8("90-702", "B", "R"), sec8("90-703", "A", "M")], ["90-713", "94-700", "90-702", "90-703"], ["s1", "s2"]);
  const front = "90-713 A from the Master sheet clashed with 94-700 A (both meet T 8:00 AM–9:20 AM) and was not kept; ";
  const reason = `${front}none of the 2 sections fit around this student's other courses — A blocked by 94-700 A (locked); B blocked by 90-702 A. No other section of 90-713 fits this student's week; move one of the clashing courses instead.`;
  const rows = [["s1", "94-700", "94-700 A", true], ["s1", "90-702", "90-702 A", true], ["s1", "90-703", "90-703 A", true], ["s2", "94-700", "94-700 A", true]];
  const other = ["s2", "90-713", `${front}none fit`];
  const page = [["s1", "90-713", reason], other];
  const without = (course) => rows.filter((a) => !(a[0] === "s1" && a[1] === course));
  // every name in the row still held: it stays, its sentence read again with no advice
  assert.deepEqual(reconcileRequirements(ds, without("90-703"), page, "s1"), [["s1", "90-713", reason.replace("; move one of the clashing courses instead.", ".")], other, ["s1", "90-703", saved("90-703")]]);
  // 90-702 A moved to B: the row named it as what blocks 90-713 B, so it goes; the requirement gets its own row
  const moved = rows.map((a) => (a[0] === "s1" && a[1] === "90-702" ? ["s1", "90-702", "90-702 B", true] : a));
  assert.deepEqual(reconcileRequirements(ds, moved, page, "s1"), [other, ["s1", "90-713", saved("90-713")]]);
  // 94-700 dropped: the clash's locked row is gone, so the row goes too
  const named = [["s1", "90-713", `${front}none fit. No other section of 90-713 fits this student's week.`], other];
  assert.deepEqual(reconcileRequirements(ds, without("94-700"), named, "s1").filter((u) => u[0] === "s1"), [["s1", "90-713", saved("90-713")], ["s1", "94-700", saved("94-700")]]);
  // the sentence names the sections that fit now: once 90-702 A goes, 90-713 B fits
  assert.deepEqual(reconcileRequirements(ds, without("90-702"), named, "s1")[0], ["s1", "90-713", `${front}none fit. Sections of 90-713 that fit this student's week: B (W 8:00AM-9:20AM).`]);
  const withUntimed = { ...ds, sections: [...ds.sections, { ...sec8("90-713", "C", "W"), meetings: [] }] };
  assert.deepEqual(reconcileRequirements(withUntimed, without("90-703"), page, "s1", false)[0],
    ["s1", "90-713", reason.replace("; move one of the clashing courses instead.", ".")]);
  // fitLine: alternatesLine's words, the fact alone when no section fits
  assert.equal(fitLine("90-713", []), "No other section of 90-713 fits this student's week.");
});

// ---- round 9 (review, 2026-11-23): tests/test_exemption_edges.py's round 9 cases, the same strings ----------------
test("round 9: a change rewrites a row that calls a section free once it is not, and the save gate agrees", () => {
  // the round 8 review's freenow case: 95-800 is an elective nobody owes; its row called B free, then 90-702 moves to C
  const ds = term8([sec8("94-700", "A", "T"), sec8("90-702", "A", "W"), sec8("90-702", "B", "R"), sec8("90-702", "C", "W"), sec8("95-800", "A", "T"), sec8("95-800", "B", "W")], ["94-700", "90-702"]);
  const freed = { assignments: [["s1", "94-700", "94-700 A", true], ["s1", "90-702", "90-702 B", true]], unplaced: [["s1", "95-800", "section B is free now"]] };
  const assignments = [freed.assignments[0], ["s1", "90-702", "90-702 C", true]];
  const words = "none of the 2 sections fit around this student's other courses — A blocked by 94-700 A (locked); B blocked by 90-702 C (locked)";
  const unplaced = reconcileRequirements(ds, assignments, freed.unplaced, "s1");
  assert.deepEqual(unplaced, [["s1", "95-800", words]]);
  assert.equal(requestReason(ds, assignments, "s1", "95-800"), words);
  assert.equal(reconcileTakesOut(ds, assignments, "s1", freed.unplaced[0]), false);
  assert.deepEqual(checkEdit("move", freed, "s1", "90-702", { assignments, unplaced }, null, ds).unplaced, unplaced);
  // a section it calls free that a change leaves with no seat: 95-800 B and 90-702 F meet on Friday in R1 (one seat)
  const fri = (course, section) => ({ ...sec8(course, section, "F"), room: "R1", roomCapacity: 1 });
  const room = term8([sec8("94-700", "A", "T"), sec8("90-702", "A", "W"), fri("90-702", "F"), sec8("95-800", "A", "T"), fri("95-800", "B")], ["94-700", "90-702"]);
  assert.deepEqual(reconcileRequirements(room, [freed.assignments[0], ["s1", "90-702", "90-702 F", true]], freed.unplaced, "s1"), [["s1", "95-800", "no seat for this student in 95-800 — A blocked by 94-700 A (locked); B full (1 / 1)"]]);
  // a change that leaves the section free keeps the row word for word
  const more = term8([...ds.sections, sec8("90-703", "A", "M")], ["94-700", "90-702"]);
  assert.deepEqual(reconcileRequirements(more, [...freed.assignments, ["s1", "90-703", "90-703 A", true]], freed.unplaced, "s1"), freed.unplaced);
  // a row of a required course that called B free goes once B meets 90-702 C, and its requirement gets its own row
  const core = term8([...ds.sections, sec8("90-703", "A", "T"), sec8("90-703", "B", "W")], ["94-700", "90-702", "90-703"]);
  const owed = { assignments: freed.assignments, unplaced: [["s1", "90-703", "section B is free now"]] };
  assert.equal(reconcileTakesOut(core, assignments, "s1", owed.unplaced[0]), true);
  const left = reconcileRequirements(core, assignments, owed.unplaced, "s1");
  assert.deepEqual(left, [["s1", "90-703", saved("90-703")]]);
  assert.equal(finalCheck(core, [], assignments, left).missing, 0);
  assert.deepEqual(checkEdit("move", owed, "s1", "90-702", { assignments, unplaced: left }, null, core).unplaced, left);
  assert.deepEqual(reconcileRequirements(core, [freed.assignments[0], ["s1", "90-702", "90-702 B", true]], owed.unplaced, "s1"), owed.unplaced);
});

test("round 9: a change reads the term's TBA answer when it writes a request's words, and the save gate reads it too", () => {
  // the round 8 review's tba case: 95-800 C has no set time and the term answered "no"
  const tba = { course: "95-800", section: "C", title: "95-800", units: 12, mini: "F", meetings: [], capacity: 40, enrolled: 0 };
  const ds = term8([sec8("94-700", "A", "M"), sec8("90-702", "A", "W"), sec8("90-702", "B", "R"), sec8("95-800", "A", "M"), sec8("95-800", "B", "W"), tba], ["94-700", "90-702"]);
  const leftOut = " (not used by this build: C has no set time)";
  const built = {
    assignments: [["s1", "90-702", "90-702 A", true], ["s1", "94-700", "94-700 A", true]],
    unplaced: [["s1", "95-800", `none of the 2 sections fit around this student's other courses — A blocked by 94-700 A (locked); B blocked by 90-702 A (locked)${leftOut}`]],
  };
  const moved = [["s1", "90-702", "90-702 B", true], built.assignments[1]];
  assert.deepEqual(applyChange(built.assignments, built.unplaced, { student: "s1", course: "90-702", toCourse: "90-702", to: "90-702 B" }, ds, false).unplaced, [["s1", "95-800", "section B is free now"]]);
  assert.deepEqual(applyChange(built.assignments, built.unplaced, { student: "s1", course: "90-702", toCourse: "90-702", to: "90-702 B" }, ds).unplaced, [["s1", "95-800", "sections B, C are free now"]]);
  // once B meets the week too, the words name the left-out section as the build does
  const more = term8([...ds.sections, sec8("90-702", "C", "W")], ["94-700", "90-702"]);
  const clashed = [["s1", "90-702", "90-702 C", true], built.assignments[1]];
  assert.deepEqual(reconcileRequirements(more, clashed, [["s1", "95-800", "section B is free now"]], "s1", false), [["s1", "95-800", `none of the 2 sections fit around this student's other courses — A blocked by 94-700 A (locked); B blocked by 90-702 C (locked)${leftOut}`]]);
  // a row that calls C free in a term that answered "no" is not true
  assert.equal(requestReason(ds, moved, "s1", "95-800", false), "section B is free now");
  const stale = [["s1", "95-800", "sections B, C are free now"]];
  const extra = term8([...ds.sections, sec8("90-703", "A", "T")], ["94-700", "90-702"]);
  const added = [...moved, ["s1", "90-703", "90-703 A", true]];
  assert.deepEqual(reconcileRequirements(extra, added, stale, "s1", false), [["s1", "95-800", "section B is free now"]]);
  assert.deepEqual(reconcileRequirements(extra, added, stale, "s1"), stale);
  // the save gate: a row of a cell's course that called C free goes when the term answered "no", and the cell's own row
  // is under its other course; the gate takes that save only with the run's answer
  const cellTerm = { ...term8([...ds.sections, sec8("90-703", "A", "T"), sec8("90-705", "A", "M")], ["94-700", "90-702", "90-705", "95-800"]), placementGroups: [cell("c0", ["90-705", "95-800"], "P")] };
  const owed = { assignments: moved, unplaced: stale };
  const next = { assignments: added, unplaced: reconcileRequirements(cellTerm, added, stale, "s1", false) };
  assert.deepEqual(next.unplaced, [["s1", "90-705", saved("90-705 or 95-800")]]);
  assert.equal(finalCheck(cellTerm, [], added, next.unplaced).missing, 0);
  assert.deepEqual(checkEdit("add", owed, "s1", "90-703", next, null, cellTerm, false).unplaced, next.unplaced);
  assert.throws(() => checkEdit("add", owed, "s1", "90-703", next, null, cellTerm), /may only change 90-703/);
  assert.deepEqual(reconcileRequirements(cellTerm, added, stale, "s1"), stale);
  // a course whose every other section has no set time
  const only = term8([sec8("94-700", "A", "M"), sec8("95-800", "A", "M"), tba], ["94-700"]);
  assert.equal(requestReason(only, [built.assignments[1]], "s1", "95-800", false), `none of the 1 section fit around this student's other courses — A blocked by 94-700 A (locked)${leftOut}`);
  assert.equal(requestReason(term8([sec8("94-700", "A", "M"), tba], ["94-700"]), [built.assignments[1]], "s1", "95-800", false), "95-800 has no set time this term, and this build does not place students in classes with no time");
});

test("round 9: the TS batch twin answers the Python one on every random change made as a batch", async () => {
  const { reconcileBatch } = await import("./advisor-scope.ts");
  let changed = 0;
  for (const c of accepted()) {
    const where = `seed ${c.seed} ${JSON.stringify(c.change)}`;
    assert.deepEqual(reconcileBatch(c.ds, c.before.assignments, c.after.assignments, c.batch.raw, c.reconciled.place_tba), c.batch.left, where);
    if (JSON.stringify(c.batch.raw) !== JSON.stringify(c.batch.left)) changed += 1;
    // a batch never leaves unlisted a requirement its own rows listed
    const listed = (rows) => new Set(rows.filter((u) => u[0] === c.change.andrew_id).map((u) => u[1]));
    const program = c.ds.students.find((s) => s.andrewId === c.change.andrew_id).program;
    const req = requirementsOf(c.ds, c.change.andrew_id, program);
    const have = new Set(c.after.assignments.filter((a) => a[0] === c.change.andrew_id).map((a) => a[1]));
    for (const m of [...req.definite.map((x) => [x]), ...req.groups.map((g) => g.courses)]) {
      if (m.some((x) => have.has(x))) continue;
      if (m.some((x) => listed(c.batch.raw).has(x))) assert.ok(m.some((x) => listed(c.batch.left).has(x)), `${where}: ${m}`);
    }
  }
  assert.ok(changed >= 50, `${changed} batches that changed a row`);
});

test("round 9: a batch takes out the rows it made false and keeps every true one (tests/test_exemption_edges.py's strings)", async () => {
  const { reconcileBatch } = await import("./advisor-scope.ts");
  // a row names as its blocker a section the batch moved the student out of: it goes, and the course gets its own row
  const moved = term8([sec8("95-703", "B", "W"), sec8("95-703", "C", "T"), sec8("95-891", "A", "T")], ["95-703", "95-891"]);
  const clash = ["s1", "95-891", "none of the 1 section fit around this student's other courses — A blocked by 95-703 C"];
  assert.deepEqual(reconcileBatch(moved, [["s1", "95-703", "95-703 C", false]], [["s1", "95-703", "95-703 B", false]], [clash]), [["s1", "95-891", saved("95-891")]]);
  // a "requirement not met" row for a requirement the batch met with its other course goes
  const cellTerm = { ...term8([sec8("90-706", "A", "M"), sec8("90-702", "A", "T"), sec8("90-702", "B", "W"), sec8("94-700", "A", "R")], ["90-706", "90-702", "94-700"]), placementGroups: [cell("c0", ["90-706", "90-702"], "P")] };
  const unmet = ["s1", "90-706", "requirement not met: this student still needs 90-706 or 90-702, and the build added no course for it."];
  const base = [["s1", "94-700", "94-700 A", true]];
  assert.deepEqual(reconcileBatch(cellTerm, base, [...base, ["s1", "90-702", "90-702 B", true]], [unmet]), []);
  // A true held row stays on either save path.
  const held = { ...term8([sec8("90-703", "A", "M"), sec8("90-701", "A", "M"), sec8("90-702", "A", "M"), sec8("94-700", "A", "T"), sec8("94-700", "B", "W")], ["90-703", "90-701", "90-702", "94-700"]), placementGroups: [cell("c0", ["90-703", "90-701"], "P"), cell("c1", ["90-701", "90-702"], "P")] };
  const heldRow = ["s1", "90-701", "already has an alternative: 90-703 A, an alternative to 90-701 in the files, is already placed (locked), so 90-701 was not added: a student takes one of them."];
  const after = [["s1", "90-703", "90-703 A", true], ["s1", "94-700", "94-700 B", false]];
  assert.deepEqual(reconcileBatch(held, [after[0], ["s1", "94-700", "94-700 A", false]], after, [heldRow]), [heldRow]);
  assert.deepEqual(reconcileRequirements(held, after, [heldRow], "s1"), [heldRow]);
  // A drop without confirmation lists the resulting missing requirement and updates the unrelated blocker.
  const drop = term8([sec8("90-701", "A", "R"), sec8("94-700", "A", "M"), sec8("95-800", "A", "M"), sec8("95-800", "B", "R")], ["90-701", "94-700"]);
  const elective = ["s1", "95-800", "none of the 2 sections fit around this student's other courses — A blocked by 94-700 A (locked); B blocked by 90-701 A"];
  assert.deepEqual(reconcileBatch(drop, [["s1", "90-701", "90-701 A", false], ["s1", "94-700", "94-700 A", true]], [["s1", "94-700", "94-700 A", true]], [elective]), [
    ["s1", "95-800", "section B is free now"], ["s1", "90-701", saved("90-701")],
  ]);
  // only the students the batch changed are read
  const other = ["s2", "95-891", clash[2]];
  assert.deepEqual(reconcileBatch({ ...moved, students: [...moved.students, { andrewId: "s2", program: "P", name: "" }] }, [["s1", "95-703", "95-703 C", false], ["s2", "95-703", "95-703 B", false]], [["s1", "95-703", "95-703 B", false], ["s2", "95-703", "95-703 B", false]], [clash, other]), [other, ["s1", "95-891", saved("95-891")]]);
  assert.deepEqual(reconcileBatch(moved, [["s1", "95-703", "95-703 C", false]], [["s1", "95-703", "95-703 C", false]], [clash]), [clash]);
});

test("round 9: a hand batch and Ask's Apply save no row the batch made false, through the real versions route", async () => {
  const { gunzipSync, gzipSync } = await import("node:zlib");
  const { installTestFirestore } = await import("./test-firestore.mjs");
  const fx = await import("./advisor-fixture.mjs");
  const { forgetNoAccess } = await import("./firebaseAdmin.ts");
  const versions = await import(new URL("../app/api/terms/[termId]/runs/[runId]/versions/route.ts", import.meta.url).href);
  const askRoute = await import(new URL("../app/api/assistant/ask/route.ts", import.meta.url).href);
  const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));
  const ungz = (b) => JSON.parse(gunzipSync(b).toString());
  const r1 = { termId: "t1", runId: "r1" };
  // the fixture's x00000003 sits in 95-703 C (TR 9:00), which meets 95-891 A, so their 95-891 row names 95-703 C
  const row = ["x00000003", "95-891", "none of the 1 section fit around this student's other courses — A blocked by 95-703 C"];
  let env;
  const fresh = () => {
    env = installTestFirestore();
    fx.seedWorld(env);
    const rows = fx.assignments().map((r) => (r[0] === "x00000003" && r[1] === "95-703" ? [r[0], r[1], "95-703 C", false] : r));
    env.seed("terms/t1/runs/r1/versions/v1", { ...env.db.read("terms/t1/runs/r1/versions/v1"), assignments: gz(rows), unplaced: gz([row, ["x00000004", "95-891", "no seat"]]) });
    for (const e of [fx.ERIN, fx.ED, fx.SUPER]) forgetNoAccess(e);
  };
  const head = () => env.db.read("terms/t1/runs/r1").headVersionId;
  const savedRows = () => ungz(env.db.read(`terms/t1/runs/r1/versions/${head()}`).unplaced);
  const want = [["x00000004", "95-891", "no seat"], ["x00000003", "95-891", saved("95-891")]];
  // Review's room fix or swap moves a student the same way: a hand batch
  fresh();
  const hand = await fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "batch", baseVersionId: head(), reason: "room fix", actions: [{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 B" }] } }, env);
  assert.equal(hand.status, 201, hand.text);
  assert.deepEqual(savedRows(), want);
  // Ask's own plan, applied as the drawer applies it (ask-apply.ts applyAskPlan)
  fresh();
  const request = "move x00000003 95-703 to B";
  const asked = await fx.call(askRoute, "POST", { email: fx.ERIN, body: { request, termId: "t1", runId: "r1", versionId: head() } }, env);
  assert.equal(asked.status, 200, asked.text);
  const plan = asked.json.plan;
  assert.deepEqual(plan.rows.map((x) => x.actions), [[{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 B" }]]);
  const applied = await fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: { kind: "batch", baseVersionId: plan.baseVersionId, reason: `Ask: ${request}`, actions: plan.rows.flatMap((x) => x.actions), via: "ask", plan: { id: plan.id, request, intents: plan.intents } } }, env);
  assert.equal(applied.status, 201, applied.text);
  assert.deepEqual(savedRows(), want);
  const ds = fx.dataset();
  assert.equal(finalCheck(ds, [], ungz(env.db.read(`terms/t1/runs/r1/versions/${head()}`).assignments), savedRows()).missing, 0);

  for (const confirmed of [false, true]) {
    fresh();
    const drop = await fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: {
      kind: "batch", baseVersionId: head(), reason: "Drop one requirement",
      actions: [{ kind: "drop", andrewId: "x00000003", course: "95-891" }],
      ...(confirmed ? { confirmRequirementDrops: true } : {}),
    } }, env);
    assert.equal(drop.status, 201, drop.text);
    assert.equal(savedRows().some(([student, course]) => student === "x00000003" && course === "95-891"), !confirmed);
    const followUp = await fx.call(versions, "POST", { email: fx.ERIN, params: r1, body: {
      kind: "batch", baseVersionId: head(), reason: "Move a different course",
      actions: [{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 B" }],
    } }, env);
    assert.equal(followUp.status, 201, followUp.text);
    const version = env.db.read(`terms/t1/runs/r1/versions/${head()}`);
    assert.equal(savedRows().some(([student, course]) => student === "x00000003" && course === "95-891"), !confirmed);
    assert.equal(version.confirmedRequirementDrops?.length ?? 0, Number(confirmed));
    assert.equal(finalCheck(ds, [], ungz(version.assignments), savedRows(), version.confirmedRequirementDrops).missing, 0);
  }
});
