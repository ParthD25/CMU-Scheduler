// The Ask plan (ask-plan.ts): intents become one checked plan against the schedule on screen. Pure; the fixture's
// seats are in advisor-fixture.mjs (95-703 A full at 3, B holds x00000003/x00000004/x00000102, C has ONE seat and
// meets when 95-891 A does; x00000003 and x00000004 still need 95-891).
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const P = await import("./ask-plan.ts");
const A = await import("./ask-auto.ts");
const fx = await import("./advisor-fixture.mjs");

const PROGRAMS = ["BIDA", "MAM"];
const world = () => [fx.dataset(), fx.assignments(), fx.unplaced()];
const plan = (intents, { ds, assignments, unplaced, scope, base = "v1" } = {}) => {
  const [d, a, u] = world();
  const dataset = ds ?? d;
  return P.expandAskIntents(intents, dataset, assignments ?? a, unplaced ?? u, scope ?? dataset.students, base);
};
const brief = (p) => p.rows.map((r) => [r.student, r.kind, r.from, r.to, r.red]);

// ---------- expansion ----------

test("a group move keeps a running seat count: the one seat in C goes to the first student, the rest are skipped as full", () => {
  const p = plan([{ kind: "move_group", select: { course: "95-703", section: "95-703 B" }, to: "95-703 C" }]);
  assert.deepEqual(brief(p), [["x00000003", "move", "95-703 B", "95-703 C", false]]);
  assert.deepEqual(p.rows[0].seatsFrom, { key: "95-703 B", before: 3, after: 2, capacity: 3 });
  assert.deepEqual(p.rows[0].seatsTo, { key: "95-703 C", before: 0, after: 1, capacity: 1 });
  assert.deepEqual(p.rows[0].actions, [{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 C" }]);
  assert.deepEqual(
    p.skipped.map((k) => [k.student, k.course, k.reason]),
    [
      ["x00000004", "95-703", "95-703 C is full (1 / 1); a section can't go over its max."],
      ["x00000102", "95-703", "95-703 C is full (1 / 1); a section can't go over its max."],
    ],
  );
  assert.equal(p.summary, "1 move · 2 skipped");
  assert.equal(P.planIntro(p), "Here is the plan: 1 move · 2 skipped. Nothing changes until you press Apply.");
  // "to a different section" picks the best open one per student, on the same running copy
  const any = plan([{ kind: "move_group", select: { course: "95-703", section: "95-703 B" }, to: null }]);
  assert.deepEqual(brief(any), [["x00000003", "move", "95-703 B", "95-703 C", false]]);
  assert.match(any.skipped[0].reason, /^no other section fits: 95-703 A is full \(3 \/ 3\); 95-703 C is full \(1 \/ 1\)$/);
  // narrowed to a program: the MAM student alone gets the seat
  const mam = plan([{ kind: "move_group", select: { course: "95-703", section: "95-703 B", program: "mam" }, to: "95-703 C" }]);
  assert.deepEqual(brief(mam), [["x00000102", "move", "95-703 B", "95-703 C", false]]);
  // already there: not a row, not a skip
  const same = plan([{ kind: "move_group", select: { course: "95-703", section: "95-703 B" }, to: "95-703 B" }]);
  assert.deepEqual([same.rows, same.skipped], [[], []]);
  assert.equal(same.summary, "Nothing to change");
});

test("the flags: everyone still unplaced in a course, everyone with a time conflict in it", () => {
  const open = plan([{ kind: "move_group", select: { course: "95-891", flag: "unplaced" }, to: "95-891 A" }]);
  assert.deepEqual(brief(open), [
    ["x00000003", "place", null, "95-891 A", false],
    ["x00000004", "place", null, "95-891 A", false],
  ]);
  assert.deepEqual(open.rows[1].seatsTo, { key: "95-891 A", before: 3, after: 4, capacity: 10 }, "the second placement sees the first");
  assert.deepEqual(open.rows[0].citations, ["x00000003 · 95-891 unplaced", "95-891 A 2 / 10"]);
  assert.equal(open.summary, "2 placements");
  // a conflict: x00000001 in 95-703 C clashes with their 95-891 A; the flag finds them, and only them (A has their old
  // seat free again; B is full, so a move there is skipped as full, never forced)
  const [ds, a, u] = world();
  a[0] = ["x00000001", "95-703", "95-703 C", false];
  const clash = plan([{ kind: "move_group", select: { course: "95-703", flag: "conflict" }, to: "95-703 A" }], { ds, assignments: a, unplaced: u });
  assert.deepEqual(brief(clash), [["x00000001", "move", "95-703 C", "95-703 A", false]]);
  const full = plan([{ kind: "move_group", select: { course: "95-703", flag: "conflict" }, to: "95-703 B" }], { ds, assignments: a, unplaced: u });
  assert.deepEqual([full.rows, full.skipped], [[], [{ student: "x00000001", course: "95-703", reason: "95-703 B is full (3 / 3); a section can't go over its max." }]]);
  assert.deepEqual(plan([{ kind: "move_group", select: { course: "95-703", flag: "conflict" }, to: "95-703 B" }]).skipped, [
    { student: "", course: "95-703", reason: "nobody matches: students with a time conflict in 95-703" },
  ]);
});

test("drops are red, one row per student with the course in their plan, placed or not", () => {
  const p = plan([{ kind: "drop_requirement", course: "95-891", program: "BIDA" }]);
  assert.deepEqual(brief(p), [
    ["x00000001", "drop", "95-891 A", null, true],
    ["x00000002", "drop", "95-891 A", null, true],
    ["x00000003", "drop", null, null, true],
    ["x00000004", "drop", null, null, true],
  ]);
  assert.deepEqual(p.rows[0].seatsFrom, { key: "95-891 A", before: 2, after: 1, capacity: 10 });
  assert.deepEqual(p.rows[1].seatsFrom, { key: "95-891 A", before: 1, after: 0, capacity: 10 }, "the second drop sees the first");
  assert.deepEqual([p.rows[0].note, p.rows[2].note], ["drops the requirement and frees the seat", "drops the requirement (was unplaced)"]);
  assert.deepEqual(p.rows[3].actions, [{ kind: "drop", andrewId: "x00000004", course: "95-891" }]);
  assert.equal(p.summary, "4 drops · 4 in red");
  assert.match(P.planIntro(p), /^Here is the plan: 4 drops · 4 in red\. The rows in red drop a requirement/);
  // one student by ID; a program nobody is in; a course nobody has
  assert.deepEqual(brief(plan([{ kind: "drop_requirement", course: "95-703", andrewId: "x00000102" }])), [["x00000102", "drop", "95-703 B", null, true]]);
  assert.deepEqual(plan([{ kind: "drop_requirement", course: "95-891", program: "MISM" }]).skipped, [{ student: "", course: "95-891", reason: "MISM isn't a program this term" }]);
  assert.deepEqual(plan([{ kind: "drop_requirement", course: "95-891", program: "MAM" }]).skipped, [{ student: "", course: "95-891", reason: "nobody in MAM has 95-891 in their plan" }]);
  assert.deepEqual(plan([{ kind: "drop_requirement", course: "93-801", andrewId: "x00000001" }]).skipped, [{ student: "x00000001", course: "93-801", reason: "93-801 is not in x00000001's plan this term" }]);
});

test("over the max only when asked in so many words: a red override row; with a seat it is a plain move", () => {
  const over = plan([{ kind: "override_capacity", andrewId: "x00000003", course: "95-703", to: "95-703 A" }]);
  assert.deepEqual(brief(over), [["x00000003", "override", "95-703 B", "95-703 A", true]]);
  assert.deepEqual([over.rows[0].overCapacity, over.rows[0].note, over.rows[0].seatsTo], [true, "over the max (4 / 3) · no conflict", { key: "95-703 A", before: 3, after: 4, capacity: 3 }]);
  assert.deepEqual(over.rows[0].actions, [{ kind: "override", andrewId: "x00000003", course: "95-703", to: "95-703 A" }]);
  assert.equal(over.summary, "1 over the max · 1 in red");
  const seat = plan([{ kind: "override_capacity", andrewId: "x00000003", course: "95-703", to: "95-703 C" }]);
  assert.deepEqual(brief(seat), [["x00000003", "move", "95-703 B", "95-703 C", false]]);
  assert.equal(seat.rows[0].note, "has a seat · no conflict");
  // the week still holds: x00000001 has 95-891 A when C meets
  assert.deepEqual(plan([{ kind: "override_capacity", andrewId: "x00000001", course: "95-703", to: "95-703 C" }]).skipped, [
    { student: "x00000001", course: "95-703", reason: "95-703 C clashes with 95-891 A in this student's week" },
  ]);
  assert.deepEqual(plan([{ kind: "override_capacity", andrewId: "x00000001", course: "95-703", to: "95-703 A" }]).skipped, [{ student: "x00000001", course: "95-703", reason: "x00000001 is already in 95-703 A" }]);
  assert.deepEqual(plan([{ kind: "override_capacity", andrewId: "x00000001", course: "95-703", to: "95-703 Z" }]).skipped, [{ student: "x00000001", course: "95-703", reason: "95-703 Z is not a section of 95-703" }]);
  // the plain move refuses what the override allows
  assert.deepEqual(plan([{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 A" }]).skipped, [
    { student: "x00000003", course: "95-703", reason: "95-703 A is full (3 / 3); a section can't go over its max." },
  ]);
});

test("fix_conflicts moves one side of each clash to a section that fits; none → said so", () => {
  const [ds, a, u] = world();
  a[0] = ["x00000001", "95-703", "95-703 C", false]; // TR 9:00, same as their 95-891 A
  const p = plan([{ kind: "fix_conflicts" }], { ds, assignments: a, unplaced: u });
  assert.deepEqual(brief(p), [["x00000001", "move", "95-703 C", "95-703 A", false]], "back to A, which has a seat again (B is full)");
  assert.deepEqual(p.rows[0].seatsTo, { key: "95-703 A", before: 2, after: 3, capacity: 3 });
  assert.match(p.rows[0].note, /^fixes the clash between 95-(703 C|891 A) and 95-(891 A|703 C)$/);
  const one = plan([{ kind: "fix_conflicts", andrewId: "x00000001" }], { ds, assignments: a, unplaced: u });
  assert.deepEqual(brief(one), brief(p));
  assert.deepEqual(plan([{ kind: "fix_conflicts", program: "MAM" }], { ds, assignments: a, unplaced: u }).skipped, [{ student: "", course: "", reason: "no time conflicts in MAM in this schedule" }]);
  assert.deepEqual(plan([{ kind: "fix_conflicts" }]).skipped, [{ student: "", course: "", reason: "no time conflicts in this schedule" }]);
  assert.deepEqual(plan([{ kind: "fix_conflicts", andrewId: "x00000002" }]).skipped, [{ student: "x00000002", course: "", reason: "x00000002 has no time conflict in this schedule" }]);
});

test("fix_conflicts never picks a Z section on its own: the only open section is Z, so the clash is skipped", () => {
  const [ds, a, u] = world();
  for (const s of ds.sections) if (s.course === "95-703" && s.section === "A") s.section = "Z1";
  for (const r of a) if (r[2] === "95-703 A") r[2] = "95-703 Z1";
  a[0] = ["x00000001", "95-703", "95-703 C", false]; // TR 9:00, same as their 95-891 A
  const p = plan([{ kind: "fix_conflicts" }], { ds, assignments: a, unplaced: u });
  assert.deepEqual(brief(p), []);
  assert.deepEqual(p.skipped.map((k) => [k.student, k.reason]), [
    ["x00000001", "95-703 C and 95-891 A meet at the same time, and no section of either fits without another clash or a full section"],
  ]);
});

test("nothing is invented: unknown students, programs, courses and sections are skipped with the reason; scope holds", () => {
  assert.deepEqual(plan([{ kind: "move", andrewId: "zz999", course: "95-703", to: null }]).skipped, [{ student: "zz999", course: "95-703", reason: "zz999 isn't in this term" }]);
  assert.deepEqual(plan([{ kind: "move_group", select: { course: "95-703", program: "MISM" }, to: "95-703 B" }]).skipped, [{ student: "", course: "95-703", reason: "MISM isn't a program this term" }]);
  assert.deepEqual(plan([{ kind: "place", andrewId: "x00000001", course: "99-999", to: null }]).skipped, [{ student: "x00000001", course: "99-999", reason: "99-999 is not in x00000001's plan this term" }]);
  // a switch to a course the engine doesn't allow as an alternative is refused by the same check Review uses
  const sw = plan([{ kind: "switch", andrewId: "x00000001", course: "95-703", to: "93-801 A" }]);
  assert.deepEqual([sw.rows.length, sw.skipped.length, sw.skipped[0].student], [0, 1, "x00000001"]);
  // scope: an advisor who may change BIDA alone never gets a MAM row, even from a group selector
  const [ds] = world();
  const bidaOnly = plan([{ kind: "move_group", select: { course: "95-703", section: "95-703 B" }, to: null }], { scope: ds.students.filter((s) => s.program === "BIDA") });
  assert.ok(bidaOnly.rows.every((r) => r.program === "BIDA") && bidaOnly.skipped.every((k) => k.student !== "x00000102"));
  assert.deepEqual(plan([{ kind: "move", andrewId: "x00000102", course: "95-703", to: null }], { scope: ds.students.filter((s) => s.program === "BIDA") }).skipped, [
    { student: "x00000102", course: "95-703", reason: "x00000102 isn't in this term" },
  ]);
});

test("the plan id is a hash of the base version and the actions; duplicate intents make one row; the cap holds", () => {
  const intents = [{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 C" }];
  const a = plan(intents);
  const b = plan(intents);
  assert.equal(a.id, b.id);
  assert.match(a.id, /^[0-9a-f]{16}$/);
  assert.notEqual(a.id, plan(intents, { base: "v2" }).id, "another base version is another plan");
  assert.equal(plan([{ kind: "move", andrewId: "x00000003", course: "95-703", to: null }]).id, a.id, "the same change by another road is the same plan");
  assert.deepEqual(a.intents, intents, "the intents ride along for follow-ups");
  assert.equal(plan([...intents, ...intents]).rows.length, 1);
  // more than ASK_PLAN_MAX_ROWS students in one selector: skipped with "narrow it", nothing planned
  const big = fx.dataset();
  big.sections = [
    { course: "11-111", section: "A", title: "Big", units: 12, mini: "F", meetings: [{ days: "M", start: 540, end: 620 }], capacity: 1000, enrolled: 0 },
    { course: "11-111", section: "B", title: "Big", units: 12, mini: "F", meetings: [{ days: "T", start: 540, end: 620 }], capacity: 1000, enrolled: 0 },
  ];
  big.students = Array.from({ length: P.ASK_PLAN_MAX_ROWS + 1 }, (_, i) => ({ andrewId: `s${String(i).padStart(5, "0")}`, program: "BIDA", name: null }));
  const bigA = big.students.map((s) => [s.andrewId, "11-111", "11-111 A", false]);
  const capped = plan([{ kind: "move_group", select: { course: "11-111" }, to: "11-111 B" }], { ds: big, assignments: bigA, unplaced: [] });
  assert.deepEqual([capped.rows.length, capped.skipped[0].reason], [0, `${P.ASK_PLAN_MAX_ROWS + 1} students match students in 11-111; narrow it to a program or a section`]);
});

// ---------- the typed group forms ----------

test("parseGroupCommand reads the group forms and nothing else", () => {
  const g = (q) => P.parseGroupCommand(q, PROGRAMS);
  assert.deepEqual(g("move every BIDA student in 95-703 B to C"), { kind: "move_group", select: { course: "95-703", program: "BIDA", section: "95-703 B" }, to: "95-703 C" });
  assert.deepEqual(g("Please move everyone in 95-703 B to a different section."), { kind: "move_group", select: { course: "95-703", program: undefined, section: "95-703 B" }, to: null });
  assert.deepEqual(g("can you put all the mam students from 95703 into section 95-703 C"), { kind: "move_group", select: { course: "95-703", program: "mam", section: undefined }, to: "95-703 C" });
  assert.deepEqual(g("move every BIDA student still needing 95-891 into A"), { kind: "move_group", select: { course: "95-891", program: "BIDA", flag: "unplaced" }, to: "95-891 A" });
  assert.deepEqual(g("place everyone unplaced in 95-891 in a different section"), { kind: "move_group", select: { course: "95-891", program: undefined, flag: "unplaced" }, to: null });
  assert.deepEqual(g("move all BIDA students with a time conflict in 95-703 to B"), { kind: "move_group", select: { course: "95-703", program: "BIDA", flag: "conflict" }, to: "95-703 B" });
  assert.deepEqual(g("drop 93-861 for every MAM student"), { kind: "drop_requirement", course: "93-861", program: "MAM" });
  assert.deepEqual(g("drop the 95-891 requirement for everyone"), { kind: "drop_requirement", course: "95-891", program: undefined });
  assert.deepEqual(g("waive 95-891 for Alan Turing"), { kind: "drop_requirement", course: "95-891", andrewId: "Alan Turing" });
  assert.deepEqual(g("put x00000004 in 95-703 A even if it's full"), { kind: "override_capacity", andrewId: "x00000004", course: "95-703", to: "95-703 A" });
  assert.deepEqual(g("move Alan Turing to 95-703 A over the max"), { kind: "override_capacity", andrewId: "Alan Turing", course: "95-703", to: "95-703 A" });
  assert.deepEqual(g("fix all the time conflicts in BIDA"), { kind: "fix_conflicts", program: "BIDA" });
  assert.deepEqual(g("resolve conflicts"), { kind: "fix_conflicts", program: undefined });
  // not group forms: one student (the strict parser's job), a program the term doesn't have, a question, a lock
  for (const q of ["move x00000003 95-703 to C", "move every MISM student in 95-703 A to B", "who is in 95-703 B?", "lock everyone in 95-703 B", "balance the 95-703 sections please"]) {
    assert.equal(g(q), null, q);
  }
  assert.deepEqual(P.parseGroupCommand("move every student in 95-703 B to C", []), { kind: "move_group", select: { course: "95-703", program: undefined, section: "95-703 B" }, to: "95-703 C" }, "a term with no program names still reads the plain form");
});

test("intentOfCommand and resolveIntentStudents turn names into IDs and refuse strangers", () => {
  const [ds] = world();
  assert.deepEqual(P.resolveIntentStudents({ kind: "drop_requirement", course: "95-891", andrewId: "Alan Turing" }, ds.students), { intent: { kind: "drop_requirement", course: "95-891", andrewId: "x00000004" } });
  assert.deepEqual(P.resolveIntentStudents({ kind: "override_capacity", course: "95-703", andrewId: "Nobody Here", to: "95-703 A" }, ds.students), { unknown: "Nobody Here" });
  assert.deepEqual(P.resolveIntentStudents({ kind: "drop_requirement", course: "95-891", program: "BIDA" }, ds.students), { intent: { kind: "drop_requirement", course: "95-891", program: "BIDA" } });
  assert.deepEqual(P.intentOfCommand({ kind: "move", who: "Grace Hopper", course: "95-703", section: "B" }, ds.students), { intent: { kind: "move", andrewId: "x00000002", course: "95-703", to: "95-703 B" } });
  assert.deepEqual(P.intentOfCommand({ kind: "put", who: "x00000003", course: "95-891", section: null }, ds.students), { intent: { kind: "place", andrewId: "x00000003", course: "95-891", to: null } });
  assert.deepEqual(P.intentOfCommand({ kind: "fix", who: "x00000001" }, ds.students), { intent: { kind: "fix_conflicts", andrewId: "x00000001" } });
  assert.deepEqual(P.intentOfCommand({ kind: "move", who: "zz", course: "95-703", section: "B" }, ds.students), { unknown: "zz" });
});

test("the model's intents are validated, never trusted: bad shapes are null, too many are null", () => {
  assert.deepEqual(P.parseAskIntents([{ kind: "move", andrewId: "x00000001", course: "95-703", to: "95-703 B" }]), [{ kind: "move", andrewId: "x00000001", course: "95-703", to: "95-703 B" }]);
  assert.equal(P.parseAskIntents([{ kind: "lock", andrewId: "x00000001", course: "95-703" }]), null);
  assert.equal(P.parseAskIntents([{ kind: "move", andrewId: "x00000001", course: "95703", to: "B" }]), null, "courses and sections in the term's spelling only");
  assert.equal(P.parseAskIntents("move everyone"), null);
  assert.equal(P.parseAskIntents(Array.from({ length: P.ASK_INTENTS_MAX + 1 }, () => ({ kind: "fix_conflicts" }))), null);
});

// ---------- follow-ups and the small decisions ----------

test("refineIntents: 'only the MAM ones' narrows, 'not <id>' drops a student, 'yes' repeats, anything else is new", () => {
  const group = [{ kind: "move_group", select: { course: "95-703", section: "95-703 B" }, to: "95-703 C" }];
  assert.deepEqual(P.refineIntents(group, "only the MAM ones", PROGRAMS), [{ kind: "move_group", select: { course: "95-703", section: "95-703 B", program: "MAM" }, to: "95-703 C" }]);
  assert.deepEqual(P.refineIntents([{ kind: "drop_requirement", course: "95-891" }], "just bida", PROGRAMS), [{ kind: "drop_requirement", course: "95-891", program: "BIDA" }]);
  assert.deepEqual(P.refineIntents([{ kind: "fix_conflicts" }], "only MAM", PROGRAMS), [{ kind: "fix_conflicts", program: "MAM" }]);
  assert.equal(P.refineIntents(group, "only the MISM ones", PROGRAMS), null, "a program the term doesn't have is not a refinement");
  const two = [
    { kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 C" },
    { kind: "move", andrewId: "x00000004", course: "95-703", to: "95-703 C" },
  ];
  assert.deepEqual(P.refineIntents(two, "not x00000003", PROGRAMS), [two[1]]);
  assert.deepEqual(P.refineIntents(two, "except X00000004", PROGRAMS), [two[0]]);
  assert.equal(P.refineIntents([two[0]], "not x00000003", PROGRAMS), null, "nothing left is not a plan");
  assert.deepEqual(P.refineIntents(two, "yes", PROGRAMS), two);
  assert.deepEqual(P.refineIntents(two, "Go ahead.", PROGRAMS), two);
  assert.equal(P.refineIntents(two, "move x00000001 95-703 to B", PROGRAMS), null);
  assert.equal(P.refineIntents(two, "who is unplaced?", PROGRAMS), null);
});

// ---------- round 8.1 (A2): a student the working run doesn't have ----------
test("NOT_IN_TERM names the term and the run; notInRunReply says which IDs only the newest upload has", () => {
  const where = { term: "Fall 2027", run: 1, status: "open" };
  assert.equal(P.NOT_IN_TERM("test0098", where), "I don't see test0098 in Fall 2027, Run #1. Use the Andrew ID, or the name as the student list spells it.");
  const newest = [{ andrewId: "test0099", program: "BIDA", name: "Test Student 099" }, { andrewId: "test0100", program: "BIDA" }];
  // no newer upload: the plain refusal
  assert.equal(P.notInRunReply(["test0099"], where, null), P.NOT_IN_TERM("test0099", where));
  // only the newest upload has it: build again (an ID in any case, or the name as the list spells it)
  assert.equal(P.notInRunReply(["test0099"], where, newest), "test0099 is in the newest upload but not in Run #1. Build again to include it.");
  assert.equal(P.notInRunReply(["TEST0099"], where, newest), "TEST0099 is in the newest upload but not in Run #1. Build again to include it.");
  assert.equal(P.notInRunReply(["Test Student 099"], where, newest), "Test Student 099 is in the newest upload but not in Run #1. Build again to include it.");
  // a list: the ones the newest upload has together, then the rest
  assert.equal(
    P.notInRunReply(["test0099", "test0098", "test0100"], { term: "Fall 2027", run: 3, status: "open" }, newest),
    "test0099 and test0100 are in the newest upload but not in Run #3. Build again to include them. I don't see test0098 in Fall 2027, Run #3. Use the Andrew ID, or the name as the student list spells it.",
  );
  assert.equal(P.notInRunReply(["test0098", "test0097"], where, newest), P.NOT_IN_TERM("test0098 and test0097", where));
});

test("notInRunReply says to build again only on an open term: a final or archived term names the run it keeps (round 8.1 review)", () => {
  const newest = [{ andrewId: "test0099", program: "BIDA", name: "Test Student 099" }, { andrewId: "test0100", program: "BIDA" }];
  const final = { term: "Fall 2027", run: 1, status: "final" };
  const archived = { term: "Fall 2027", run: 1, status: "archived" };
  assert.equal(
    P.notInRunReply(["test0099"], final, newest),
    "test0099 is in the newest upload but not in Run #1, the run this final term keeps. An admin can take it back from final first with Undo final (admin) on Export, then build again.",
  );
  assert.equal(P.notInRunReply(["test0099"], archived, newest), "test0099 is in the newest upload but not in Run #1, the run this archived term keeps.");
  assert.equal(
    P.notInRunReply(["test0099", "test0098", "test0100"], { ...archived, run: 3 }, newest),
    "test0099 and test0100 are in the newest upload but not in Run #3, the run this archived term keeps. I don't see test0098 in Fall 2027, Run #3. Use the Andrew ID, or the name as the student list spells it.",
  );
  for (const where of [final, archived]) assert.ok(!P.notInRunReply(["test0099", "test0100"], where, newest).includes("Build again"), where.status);
  // the Undo final pointer is the one finalNoProposals already gives
  assert.ok(P.notInRunReply(["test0099"], final, newest).includes("Undo final (admin) on Export"));
});

test("newerUploadId: the term's newest upload only when the run was built on another, never its own base", () => {
  assert.equal(P.newerUploadId(null, "ds1", null), null, "no upload on the term");
  assert.equal(P.newerUploadId("ds1", "ds1", {}), null, "the run is on the newest upload");
  assert.equal(P.newerUploadId("ds2", "ds1", { derived: false }), "ds2", "an older upload: look in the newest");
  assert.equal(P.newerUploadId("ds2", "ds1d", { derived: true, baseDatasetId: "ds2" }), null, "derived from the newest: the run has its students");
  assert.equal(P.newerUploadId("ds3", "ds1d", { derived: true, baseDatasetId: "ds2" }), "ds3", "derived from an older upload");
  assert.equal(P.newerUploadId("ds2", "ds1", null), "ds2", "the run's dataset unreadable: still one look in the newest");
});

test("the no-model hints point to the panel by its title: Settings › Model key (round 8.1)", async () => {
  const { readFileSync } = await import("node:fs");
  const panel = readFileSync(new URL("../app/(app)/settings/ModelKey.tsx", import.meta.url), "utf8");
  assert.match(panel, /<Panel title="Model key"/, "the panel the hints name");
  for (const hint of [P.NO_MODEL_HINT, P.NO_MODEL_QUESTIONS_HINT, P.NO_MODEL_QUESTIONS_HINT_ONE_TERM, P.noModelHint(true, false), P.noModelHint(false)]) {
    assert.ok(hint.includes("the App owner adds a model key under Settings › Model key (or sets one on the server)."), hint);
    assert.ok(!hint.includes("Settings › Ask"), hint);
  }
});

test("looksLikeQuestion, the manual list, and the words", async () => {
  for (const q of ["who is still unplaced?", "how many unplaced", "Which sections are full", "show me 95-703 B", "is x00000003 placed", "list the conflicts", "any section over its max", "anything over the max", "anyone unplaced in 95-703", "any conflicts for test0004"]) assert.ok(P.looksLikeQuestion(q), q);
  for (const q of ["move x00000003 95-703 to C", "balance the 95-703 sections please", "can you move everyone out of B"]) assert.ok(!P.looksLikeQuestion(q), q);
  // round 8.1 review: an "any…" opener with a change verb anywhere is a change request the typed forms missed, not a question
  for (const q of ["anyone in 95-703 A move to B", "Any BIDA students in 95-703 A, move them to C please", "anybody in 95-703 A should move to 95-703 C", "anyone who is in 95-703 A, put them in C", "anything in 95-703 A, switch it to B", "Anyone in 95-703 A should be moved to section B.", "any conflicts for test0004 fix them"]) {
    assert.ok(!P.looksLikeQuestion(q), q);
  }
  for (const q of ["lock x00000003 in 95-703 B", "please map MSPPM to BIDA", "Can you exempt x00000001 from 95-891"]) assert.ok(P.STILL_MANUAL_RE.test(q), q);
  assert.ok(!P.STILL_MANUAL_RE.test("move x00000003 to a different section of 95-703"));
  assert.equal(P.NOT_IN_TERM("Nobody Here"), "I don't see Nobody Here in this term. Use the Andrew ID, or the name as the student list spells it.");
  assert.match(P.NO_MODEL_HINT, /^I can do typed changes without a model: /);
  assert.ok(!/MCP|WebGL|S3|FERPA/.test(P.NO_MODEL_HINT + P.STILL_MANUAL));
  // round 8.2: every change form the hint lists is read once filled in, the list form as a list of two IDs
  const [ds] = world();
  const forms = P.NO_MODEL_HINT.replace(/^I can do typed changes without a model: /, "").split(". For anything else")[0].split(" · ");
  const fill = (f) => {
    const ids = ["x00000003", "x00000004"];
    return f
      .replaceAll("<Andrew ID>", () => ids.shift())
      .replace("<course> <section> to <section>", "95-703 B to C")
      .replace("in <section> to <section>", "in 95-703 B to C")
      .replaceAll("<student>", "x00000003")
      .replaceAll("<program>", "BIDA")
      .replaceAll("<course>", "95-703")
      .replaceAll("<section>", "C")
      // 2026-11-05: the room forms (ask-rooms.ts)
      .replaceAll("<room>", "HBH 1002")
      .replaceAll("<seats>", "40");
  };
  assert.ok(forms.includes("move <Andrew ID>, <Andrew ID> from <course> <section> to <section>"), forms.join(" | "));
  const { parseRoomCommand } = await import("./ask-rooms.ts");
  for (const f of forms) assert.ok(P.parseGroupCommand(fill(f), PROGRAMS) ?? P.parseIdListCommand(fill(f), ds.students) ?? A.parseChangeCommand(fill(f)) ?? parseRoomCommand(fill(f)), fill(f));
  assert.deepEqual(P.parseIdListCommand(fill(forms[1]), ds.students)?.intents.map((it) => [it.andrewId, it.to, it.from]), [["x00000003", "95-703 C", "95-703 B"], ["x00000004", "95-703 C", "95-703 B"]]);
  assert.equal(P.describeSelector({ course: "95-703", program: "BIDA", flag: "unplaced" }), "BIDA students still unplaced in 95-703");
  assert.equal(P.describeSelector({ course: "95-703", section: "95-703 B" }), "students in 95-703 B");
  assert.equal(P.nameOrId({ andrewId: "x00000004", name: "Alan Turing" }), "x00000004 · Alan Turing");
  assert.equal(P.nameOrId({ andrewId: "x00000004", name: null }), "x00000004");
});

test("namesInRequest: the students a sentence names, by position; the model gets ID · name for those alone", () => {
  const [ds] = world();
  assert.deepEqual(P.namesInRequest("Alan Turing should be in 95-703 C instead", ds.students), [{ andrewId: "x00000004", name: "Alan Turing" }]);
  assert.deepEqual(P.namesInRequest("swap Hopper, Grace with TURING ALAN please", ds.students).map((n) => n.andrewId), ["x00000002", "x00000004"]);
  assert.deepEqual(P.namesInRequest("move x00000003 95-703 to C", ds.students), [], "an ID is not a name");
  assert.deepEqual(P.namesInRequest("the Mam students in 95-703", ds.students), [], "one word of a name is not a person");
  // round 2 (2026-10-31, policy): one student's first name or surname where a person goes names that student (it was
  // "not a person" before; the plan card shows the full name and the Andrew ID, and Apply is explicit)
  assert.deepEqual(P.namesInRequest("Grace should move", ds.students), [{ andrewId: "x00000002", name: "Grace Hopper" }]);
  assert.deepEqual(P.namesInRequest("grace hopper's week, and Grace", ds.students).map((n) => n.andrewId), ["x00000002"], "once");
  assert.deepEqual(P.namesInRequest("", ds.students), []);
  assert.equal(P.namesInRequest("Ada Lovelace, Grace Hopper, Alan Turing, Mary Mam", ds.students, 2).length, 2, "capped");
});

// ---------- round 8: more typed forms, add back, the plan record, typed undo, gibberish ----------

test("round 8 (A4): 'move all BIDA students into 95-703 C' takes everyone with the course, whatever section they sit in", () => {
  const g = (q) => P.parseGroupCommand(q, PROGRAMS);
  assert.deepEqual(g("move all BIDA students into 95-703 C"), { kind: "move_group", select: { course: "95-703", program: "BIDA" }, to: "95-703 C" });
  assert.deepEqual(g("put everyone in 95-703 C"), { kind: "move_group", select: { course: "95-703", program: undefined }, to: "95-703 C" });
  assert.equal(g("move every MISM student in 95-703 A to B"), null, "a program the term doesn't have still parses as nothing");
  assert.equal(g("move x00000003 to 95-703 C"), null, "one student is the strict parser's job");
  const p = plan([g("move all BIDA students into 95-703 C")]);
  assert.deepEqual(brief(p), [["x00000003", "move", "95-703 B", "95-703 C", false]], "the one seat in C; the others are skipped as full, A's students included");
  assert.deepEqual(p.skipped.map((k) => k.student).sort(), ["x00000001", "x00000002", "x00000004"]);
});

test("round 8 (A4): a list of IDs, joined by commas, spaces or 'and'; unknown IDs come back together", () => {
  const [ds] = world();
  const r = P.parseIdListCommand("move x00000001, x00000002 and x00000004 to 95-703 B", ds.students);
  assert.deepEqual(r, {
    intents: [
      { kind: "move", andrewId: "x00000001", course: "95-703", to: "95-703 B" },
      { kind: "move", andrewId: "x00000002", course: "95-703", to: "95-703 B" },
      { kind: "move", andrewId: "x00000004", course: "95-703", to: "95-703 B" },
    ],
    unknown: [],
  });
  assert.deepEqual(P.parseIdListCommand("put x00000003 x00000004 in 95-891 A", ds.students).intents.map((it) => it.andrewId), ["x00000003", "x00000004"]);
  assert.equal(P.parseIdListCommand("move x00000003 and X00000003 to 95-703 C", ds.students).intents.length, 1, "the same ID twice is one row");
  assert.deepEqual(P.parseIdListCommand("move x00000003, x00000009 and x00000010 to 95-703 C", ds.students).unknown, ["x00000009", "x00000010"]);
  assert.equal(P.parseIdListCommand("move x00000003 to 95-703 C", ds.students), null, "one ID is not a list");
  assert.equal(P.parseIdListCommand("move every student in 95-703 B to C", ds.students), null);
  assert.equal(P.parseIdListCommand("who is in 95-703 B", ds.students), null);
  const two = plan(P.parseIdListCommand("put x00000003 x00000004 in 95-891 A", ds.students).intents);
  assert.deepEqual(brief(two), [
    ["x00000003", "place", null, "95-891 A", false],
    ["x00000004", "place", null, "95-891 A", false],
  ]);
});

test("round 8 (A10): add a course back after a drop: unplaced with the Ask reason, or placed and locked when a section is named", () => {
  const g = (q) => P.parseGroupCommand(q, PROGRAMS);
  assert.deepEqual(g("add 95-891 back for x00000003"), { kind: "add_requirement", andrewId: "x00000003", course: "95-891", to: null });
  assert.deepEqual(g("add the 95-891 requirement for Alan Turing"), { kind: "add_requirement", andrewId: "Alan Turing", course: "95-891", to: null });
  assert.deepEqual(g("put x00000003 back in 95-891 A"), { kind: "add_requirement", andrewId: "x00000003", course: "95-891", to: "95-891 A" });
  assert.deepEqual(g("restore 95-891 A back to x00000003"), { kind: "add_requirement", andrewId: "x00000003", course: "95-891", to: "95-891 A" });
  assert.deepEqual(P.resolveIntentStudents(g("add 95-891 back for Alan Turing"), fx.dataset().students), { intent: { kind: "add_requirement", andrewId: "x00000004", course: "95-891", to: null } });
  assert.deepEqual(P.parseAskIntents([{ kind: "add_requirement", andrewId: "x00000003", course: "95-891", to: null }]), [{ kind: "add_requirement", andrewId: "x00000003", course: "95-891", to: null }]);
  // x00000003 after a drop of 95-891: nothing of it in the plan; added back as unplaced, or into A locked
  const [, a, u] = world();
  const dropped = u.filter((r) => !(r[0] === "x00000003" && r[1] === "95-891"));
  const back = plan([{ kind: "add_requirement", andrewId: "x00000003", course: "95-891", to: null }], { assignments: a, unplaced: dropped });
  assert.deepEqual(brief(back), [["x00000003", "add", null, null, false]]);
  assert.deepEqual(back.rows[0].actions, [{ kind: "add", andrewId: "x00000003", course: "95-891" }]);
  assert.equal(back.rows[0].note, "added back; needs a section (shows as unplaced)");
  assert.equal(back.summary, "1 added back");
  const placed = plan([{ kind: "add_requirement", andrewId: "x00000003", course: "95-891", to: "95-891 A" }], { assignments: a, unplaced: dropped });
  assert.deepEqual(brief(placed), [["x00000003", "add", null, "95-891 A", false]]);
  assert.deepEqual(placed.rows[0].actions, [{ kind: "add", andrewId: "x00000003", course: "95-891", to: "95-891 A" }]);
  assert.deepEqual(placed.rows[0].seatsTo, { key: "95-891 A", before: 2, after: 3, capacity: 10 });
  // already in the plan (placed or still unplaced): skipped; a section of another course: skipped; a free slot: added
  assert.deepEqual(plan([{ kind: "add_requirement", andrewId: "x00000003", course: "95-891", to: null }]).skipped.map((k) => k.reason), ["95-891 is already in x00000003's plan"]);
  assert.match(plan([{ kind: "add_requirement", andrewId: "x00000003", course: "95-891", to: "95-703 A" }], { assignments: a, unplaced: dropped }).skipped[0].reason, /is not a section of 95-891/);
  const free = plan([{ kind: "add_requirement", andrewId: "x00000001", course: "93-801", to: "93-801 A" }]); // x00000001 (BIDA) has no 93-801; F 9:00 is free
  assert.deepEqual(brief(free), [["x00000001", "add", null, "93-801 A", false]]);
});

test("round 8 (A10): the 'add' assistant action puts the course back as unplaced or placed and locked", async () => {
  const S = await import("./assistant-plan.ts");
  const [ds, a, u] = world();
  const catalog = S.catalogFromDataset(ds);
  const dropped = u.filter((r) => !(r[0] === "x00000003" && r[1] === "95-891"));
  assert.deepEqual(S.parseAssistantActions([{ kind: "add", andrewId: "x00000003", course: "95-891" }]), [{ kind: "add", andrewId: "x00000003", course: "95-891" }]);
  assert.deepEqual(S.parseAssistantActions([{ kind: "add", andrewId: "x00000003", course: "95-891", to: "95-891 A" }]), [{ kind: "add", andrewId: "x00000003", course: "95-891", to: "95-891 A" }]);
  const open = S.applyAssistantActions(a, dropped, [{ kind: "add", andrewId: "x00000003", course: "95-891" }], catalog);
  assert.equal(open.ok, true);
  assert.deepEqual(open.unplaced.find((r) => r[0] === "x00000003" && r[1] === "95-891"), ["x00000003", "95-891", S.ADDED_FROM_ASK]);
  assert.deepEqual(open.preview.map((r) => [r.kind, r.student, r.course, r.from, r.to]), [["add", "x00000003", "95-891", null, null]]);
  const placed = S.applyAssistantActions(a, dropped, [{ kind: "add", andrewId: "x00000003", course: "95-891", to: "95-891 A" }], catalog);
  assert.equal(placed.ok, true);
  assert.deepEqual(placed.assignments.find((r) => r[0] === "x00000003" && r[1] === "95-891"), ["x00000003", "95-891", "95-891 A", true]);
  // a core course with no sections this term can still come back as unplaced (2026-11-05, AI-layer audit: only a
  // program's core, the rule expandAskIntents applies, so a hand-posted batch can't store a row for a made-up course);
  // a placement needs a real section
  const withCore = S.catalogFromDataset({ ...ds, programs: ds.programs.map((p) => (p.name === "MAM" ? { ...p, coreCourses: [...p.coreCourses, "93-861"] } : p)) });
  assert.deepEqual(withCore.coreCourses, ["95-703", "95-891", "93-801", "93-861"]);
  const noSections = S.applyAssistantActions(a, u, [{ kind: "add", andrewId: "x00000001", course: "93-861" }], withCore);
  assert.equal(noSections.ok, true);
  assert.deepEqual(noSections.unplaced.find((r) => r[0] === "x00000001" && r[1] === "93-861"), ["x00000001", "93-861", S.ADDED_FROM_ASK]);
  assert.equal(S.applyAssistantActions(a, u, [{ kind: "add", andrewId: "x00000001", course: "93-861" }], catalog).reason, "Course 93-861 is not in this term.", "no program lists it: refused");
  assert.equal(S.applyAssistantActions(a, u, [{ kind: "add", andrewId: "x00000001", course: "99-999" }], withCore).reason, "Course 99-999 is not in this term.");
  assert.equal(S.applyAssistantActions(a, u, [{ kind: "add", andrewId: "x00000001", course: "93-861", to: "93-861 A" }], withCore).ok, false);
  assert.match(S.applyAssistantActions(a, u, [{ kind: "add", andrewId: "x00000001", course: "95-703" }], catalog).reason, /already placed/);
  const { describeBatchChanges } = await import("./audit-text.ts");
  assert.equal(describeBatchChanges([{ kind: "add", student: "x00000003", course: "95-891", from: null, to: null }]), "x00000003 95-891 — → added back, needs a section");
  assert.equal(describeBatchChanges([{ kind: "drop", student: "x00000003", course: "95-891", from: "95-891 A", to: null }]), "x00000003 95-891 A → dropped");
});

test("round 8: the plan record an Apply sends is validated (16-hex id, request cut to 300, bounded intents)", () => {
  const p = plan([{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 C" }]);
  const rec = P.parseAskPlanRecord({ id: p.id, request: "  move   x00000003 95-703 to C ", intents: p.intents });
  assert.deepEqual(rec, { id: p.id, request: "move x00000003 95-703 to C", intents: p.intents });
  assert.equal(P.parseAskPlanRecord({ id: p.id, request: "x".repeat(400), intents: [] }).request.length, P.ASK_RECORD_REQUEST_MAX);
  for (const bad of [null, "plan", { id: "not-hex", request: "x", intents: [] }, { id: p.id, intents: [] }, { id: p.id, request: "x", intents: [{ kind: "lock" }] }, { id: p.id, request: "x" }]) {
    assert.equal(P.parseAskPlanRecord(bad), null, JSON.stringify(bad));
  }
});

test("round 8 (A1, A11, A9): typed 'undo' is caught; one period after a skipped reason; a sentence that names nothing is not understood", () => {
  for (const q of ["undo", "Undo that", "undo that change", "undo the most recent change", "please revert the last change", "roll back", "take it back", "can you undo it"]) assert.ok(P.UNDO_RE.test(q), q);
  for (const q of ["move x00000003 95-703 to C", "who undid the change?"]) assert.ok(!P.UNDO_RE.test(q), q);
  // 2026-10-31: typed "undo" offers the newest Ask change with its Undo button (the button's confirm undoes it)
  assert.equal(P.undoOffer(4, "move x00000003 95-703 to C", 1), 'The most recent Ask change is version 4 ("move x00000003 95-703 to C", 1 row). Press Undo to take it back; rows someone changed since stay as they are.');
  const one = plan([{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 A" }]);
  assert.equal(P.planIntro(one), "Nothing to apply: 95-703 A is full (3 / 3); a section can't go over its max.", "no doubled period");
  const [ds] = world();
  const nothing = (q) => P.recognizesNothing(q, ds.students, PROGRAMS);
  for (const q of ["asdf qwer zxcv", "lorem ipsum dolor", "blorp the florp"]) assert.equal(nothing(q), true, q);
  for (const q of ["move x00000003 95-703 to C", "who is unplaced", "bida", "95-703", "Alan Turing", "summary", "compare with 2025", "balance the sections please", "hello"]) assert.equal(nothing(q), false, q);
  assert.equal(P.notUnderstood(true), "I didn't understand that. Try one of these: move x00000003 95-703 to C · who is still unplaced in BIDA? · how many MISM students took 95-703 last fall.");
  assert.match(P.notUnderstood(false), /sections 95-703\.$/);
  assert.ok(!P.notUnderstood(false).includes("last fall"));
  assert.ok(!P.noModelHint(true, false).includes("last fall") && P.noModelHint(true, true).includes("last fall"));
  assert.equal(P.NOT_HEAD_RUN, "Plans are made on the working run; the run on screen is not it. Open the working run first.");
});

test("the ID-list form matches one way only: long lists that don't fit fail fast, separators still all work (round 8 code review)", () => {
  const ds = { students: Array.from({ length: 40 }, (_, i) => ({ andrewId: `x${String(i + 1).padStart(8, "0")}`, program: "BIDA" })) };
  const ids = ds.students.map((s) => s.andrewId);
  // eight or more IDs with no section letter, or a trailing word, used to backtrack for seconds
  for (const q of [`move ${ids.join(" ")} to 95-703`, `move ${ids.join(", ")} to 95-703 C tomorrow`, `move ${ids.slice(0, 9).join(" ")} to 95-703 please thanks`]) {
    const t0 = performance.now();
    assert.equal(P.parseIdListCommand(q, ds.students), null);
    assert.ok(performance.now() - t0 < 100, `${q.slice(0, 40)}… took ${Math.round(performance.now() - t0)} ms`);
  }
  const t0 = performance.now();
  assert.equal(P.parseIdListCommand(`move ${ids.join(", ")} to 95-703 C`, ds.students).intents.length, 40);
  assert.ok(performance.now() - t0 < 100);
  for (const sep of [", ", ",", " and ", " & ", " + ", " ", " , "]) {
    assert.deepEqual(P.parseIdListCommand(`move x00000001${sep}x00000002 to 95-703 C`, ds.students)?.intents.map((it) => it.andrewId), ["x00000001", "x00000002"], JSON.stringify(sep));
  }
  // a course code or a word without a digit is never read as an ID
  assert.equal(P.parseIdListCommand("move x00000001 95-703 to 95-703 C", ds.students), null);
});

// ---------- round 8.2 (review §4.2): a list of IDs with the section it comes from ----------
/** The fixture plus an either/or pair for BIDA (round 8.2): 90-713 A (F 13:00, max 50) holds x00000001 … x00000003;
 *  90-714 A (F 15:00, max `cap`) is empty. Both are BIDA cores and one placement group, so a 90-713 student may switch. */
function withChoice(cap = 60) {
  const [ds, a, u] = world();
  const sec = (course, start, capacity) => ({ course, section: "A", title: course, units: 12, mini: "F", meetings: [{ days: "F", start, end: start + 80 }], capacity, enrolled: 0 });
  ds.sections.push(sec("90-713", 780, 50), sec("90-714", 900, cap));
  ds.programs.find((p) => p.name === "BIDA").coreCourses.push("90-713", "90-714");
  ds.placementGroups = [{ id: "stats_choice", courses: ["90-713", "90-714"], programs: ["BIDA"] }];
  return { ds, assignments: [...a, ...["x00000001", "x00000002", "x00000003"].map((id) => [id, "90-713", "90-713 A", false])], unplaced: u };
}

test("round 8.2: parseIdList reads a source before the target: from, out of, in or none; the course is the source's", () => {
  const four = { ids: ["test0004", "test0007", "test0022", "test0025"], course: "90-713", to: "90-714 A", from: "90-713 A" };
  // the review's sentence, and with the Oxford comma
  assert.deepEqual(A.parseIdList("Move test0004, test0007, test0022 and test0025 from 90-713 A to 90-714 A"), four);
  assert.deepEqual(A.parseIdList("Move test0004, test0007, test0022, and test0025 from 90-713 A to 90-714 A"), four);
  const src = (q) => {
    const r = A.parseIdList(q);
    return r && [r.ids.join(" "), r.course, r.to, r.from ?? null];
  };
  // a bare target letter is a section of the source course; a full key of the same course reads the same
  assert.deepEqual(src("move x00000003 and x00000004 from 95-703 B to C"), ["x00000003 x00000004", "95-703", "95-703 C", "95-703 B"]);
  assert.deepEqual(src("move x00000003 and x00000004 from 95-703 B to section 95-703 C"), ["x00000003 x00000004", "95-703", "95-703 C", "95-703 B"]);
  assert.deepEqual(src("please move x00000003 & x00000004 out of 95-703 B into C, thanks"), ["x00000003 x00000004", "95-703", "95-703 C", "95-703 B"]);
  assert.deepEqual(src("move x00000003 x00000004 95-703 B to C"), ["x00000003 x00000004", "95-703", "95-703 C", "95-703 B"], "a source with no from-word");
  assert.deepEqual(src("move x00000003, x00000004 in 95-703 section B to section C"), ["x00000003 x00000004", "95-703", "95-703 C", "95-703 B"], "'in' before a target is a source");
  assert.deepEqual(src("move the students x00000003 + x00000004 from 95703B to 95-703C."), ["x00000003 x00000004", "95-703", "95-703 C", "95-703 B"]);
  // no source letter: no from; a target in another course keeps the source course (checkChangeRequest decides)
  assert.deepEqual(src("move x00000003, x00000004 from 95-703 to C"), ["x00000003 x00000004", "95-703", "95-703 C", null]);
  assert.deepEqual(src("switch x00000001, x00000002 from 90-713 to 90-714 A"), ["x00000001 x00000002", "90-713", "90-714 A", null]);
  // no source: the target names the course, as before; "in" right before the target stays a target
  assert.deepEqual(src("move x00000001, x00000002 and x00000004 to 95-703 B"), ["x00000001 x00000002 x00000004", "95-703", "95-703 B", null]);
  assert.deepEqual(src("put x00000003 x00000004 in 95-891 A"), ["x00000003 x00000004", "95-891", "95-891 A", null]);
  // not this form: no course anywhere, a source that is not a course, one ID, words after the target, a question
  for (const q of ["move x00000003, x00000004 to C", "move x00000003, x00000004 from B to C", "move x00000003 from 95-703 B to C", "move x00000003, x00000004 from 95-703 B to C tomorrow", "who is in 95-703 B"]) {
    assert.equal(A.parseIdList(q), null, q);
  }
});

test("round 8.2: every separator, the Oxford comma among them, reads the same three IDs", () => {
  for (const [a, b] of [[", ", ", and "], [",", ",and "], [" and ", " and "], [", ", " , and "], [" & ", " & "], [" + ", " + "], [" ", " "], [", ", " and "]]) {
    const q = `move x00000001${a}x00000002${b}x00000003 from 95-703 A to B`;
    assert.deepEqual(A.parseIdList(q)?.ids, ["x00000001", "x00000002", "x00000003"], q);
  }
  // "and" is never an ID (no digit) and never part of one; an ID that starts with "and" is still an ID
  assert.deepEqual(A.parseIdList("move x00000001, and2x to 95-703 B")?.ids, ["x00000001", "and2x"]);
  assert.equal(A.parseIdList("move x00000001, and to 95-703 B"), null);
});

test("round 8.2: the review's sentence plans the switch from the source course; the old reading skipped everyone", () => {
  const { ds, assignments, unplaced } = withChoice(2);
  const r = P.parseIdListCommand("Move x00000001, x00000002, and x00000003 from 90-713 A to 90-714 A", ds.students);
  assert.deepEqual(r.unknown, []);
  assert.deepEqual(r.intents.map((it) => [it.andrewId, it.course, it.to]), [["x00000001", "90-713", "90-714 A"], ["x00000002", "90-713", "90-714 A"], ["x00000003", "90-713", "90-714 A"]]);
  const p = plan(r.intents, { ds, assignments, unplaced });
  // 90-714 A has two seats: two switches, the third student skipped as full on the running count
  assert.deepEqual(brief(p), [["x00000001", "switch", "90-713 A", "90-714 A", false], ["x00000002", "switch", "90-713 A", "90-714 A", false]]);
  assert.deepEqual(p.rows[0].actions, [{ kind: "drop", andrewId: "x00000001", course: "90-713" }, { kind: "place", andrewId: "x00000001", course: "90-714", to: "90-714 A" }]);
  assert.equal(p.rows[0].note, "switches to 90-714 · no conflict");
  assert.deepEqual(p.skipped.map((k) => [k.student, k.course, k.reason]), [["x00000003", "90-713", "90-714 A is full (2 / 2); a section can't go over its max."]]);
  assert.equal(p.summary, "2 course switches · 1 skipped");
  // the target-only form reads the target's course, which these students don't hold: every one skipped
  const old = plan(P.parseIdListCommand("move x00000001, x00000002 to 90-714 A", ds.students).intents, { ds, assignments, unplaced });
  assert.deepEqual([old.rows.length, old.skipped.map((k) => k.reason)], [0, ["90-714 is not in x00000001's plan this term.", "90-714 is not in x00000002's plan this term."]]);
  // a course that is no alternative is refused with checkChangeRequest's one sentence, never planned
  const other = plan(P.parseIdListCommand("move x00000003 and x00000004 from 95-703 B to 95-891 A", ds.students).intents, { ds, assignments, unplaced });
  assert.deepEqual(other.skipped.map((k) => k.reason), ["95-891 A is not a section of 95-703 or of an alternative the engine allows.", "95-891 A is not a section of 95-703 or of an alternative the engine allows."]);
  // an unknown ID comes back once, however often it was typed; the same ID twice is one row
  const dup = P.parseIdListCommand("move x00000001, zz0001, ZZ0001 and X00000001 from 90-713 A to 90-714 A", ds.students);
  assert.deepEqual([dup.intents.map((it) => it.andrewId), dup.unknown], [["x00000001"], ["zz0001"]]);
});

test("round 8.2: the source part keeps the ID-list form fast: 40 IDs from a section, and junk after a source, fail or pass in under 100 ms", () => {
  const ds = { students: Array.from({ length: 40 }, (_, i) => ({ andrewId: `x${String(i + 1).padStart(8, "0")}`, program: "BIDA" })) };
  const ids = ds.students.map((s) => s.andrewId);
  const oxford = `${ids.slice(0, -1).join(", ")}, and ${ids[ids.length - 1]}`;
  const timed = (q) => {
    const t0 = performance.now();
    const r = P.parseIdListCommand(q, ds.students);
    const ms = performance.now() - t0;
    assert.ok(ms < 100, `${q.slice(0, 40)}… took ${Math.round(ms)} ms`);
    return r;
  };
  assert.equal(timed(`move ${ids.join(", ")} from 95-703 B to C`).intents.length, 40);
  assert.equal(timed(`move ${oxford} out of 95-703 B into 95-703 C`).intents.length, 40);
  assert.deepEqual(timed(`move ${ids.join(" ")} 95-703 B to C`).intents[0], { kind: "move", andrewId: "x00000001", course: "95-703", to: "95-703 C", from: "95-703 B" });
  for (const q of [
    `move ${ids.join(", ")} from 95-703 B to C tomorrow`,
    `move ${ids.join(" ")} from 95-703 B`,
    `move ${oxford} from 95-703 B to`,
    `move ${ids.join(" and ")} out of 95-703 section B section to C D`,
    `move ${ids.join(" ")} in 95-703 in 95-703 in 95-703 B to C`,
    `move ${ids.join(", ")} from from 95-703 B to C`,
  ]) {
    assert.equal(timed(q), null, q.slice(-40));
  }
});

test("round 8.2: idListOf: a 'who' that is exactly a list of IDs; one ID, a name or a list of names stays one 'who'", () => {
  assert.deepEqual(A.idListOf("x00000003, x00000004, and x00000001"), ["x00000003", "x00000004", "x00000001"]);
  assert.deepEqual(A.idListOf("the students x00000003 & x00000004"), ["x00000003", "x00000004"]);
  assert.deepEqual(A.idListOf("student x00000003 x00000004"), ["x00000003", "x00000004"]);
  for (const who of ["x00000003", "student x00000003", "Alan Turing", "Ada Lovelace and Grace Hopper", "x00000003 and Ada", "x00000003, x00000004 in", "x00000003 95-703"]) {
    assert.equal(A.idListOf(who), null, who);
  }
});

test("round 8.2: idListOfCommand reads a one-student form once per ID: swap, fix, a different section, put; unknown IDs come back alone", () => {
  const [ds] = world();
  const S = ds.students;
  assert.deepEqual(P.idListOfCommand("swap 95-703 to 95-891 A for x00000003 and x00000004", S), {
    intents: [
      { kind: "switch", andrewId: "x00000003", course: "95-703", to: "95-891 A" },
      { kind: "switch", andrewId: "x00000004", course: "95-703", to: "95-891 A" },
    ],
    unknown: [],
  });
  assert.deepEqual(P.idListOfCommand("fix the time conflicts for x00000001, x00000002", S).intents, [
    { kind: "fix_conflicts", andrewId: "x00000001" },
    { kind: "fix_conflicts", andrewId: "x00000002" },
  ]);
  assert.deepEqual(P.idListOfCommand("move x00000003, x00000004 to a different section of 95-703", S).intents, [
    { kind: "move", andrewId: "x00000003", course: "95-703", to: null },
    { kind: "move", andrewId: "x00000004", course: "95-703", to: null },
  ]);
  assert.deepEqual(P.idListOfCommand("put x00000003, x00000004 in 95-891", S).intents.map((it) => [it.kind, it.andrewId, it.to]), [["place", "x00000003", null], ["place", "x00000004", null]]);
  assert.deepEqual(P.idListOfCommand("fix the conflicts for x00000001, zz0009 and x00000001", S), { intents: [{ kind: "fix_conflicts", andrewId: "x00000001" }], unknown: ["zz0009"] });
  // not a list of IDs, or no strict form: null (the one-student path, or nothing)
  for (const q of ["move x00000003 95-703 to C", "move Ada Lovelace and Grace Hopper 95-703 to C", "fix the conflicts for Alan Turing", "who is in 95-703 B"]) {
    assert.equal(P.idListOfCommand(q, S), null, q);
  }
  // "move <ids> to 95-703" names no section: no ID-list move (pinned null above), the "a different section" form here
  const ids = Array.from({ length: 40 }, (_, i) => `x${String(i + 1).padStart(8, "0")}`);
  const many = { students: ids.map((andrewId) => ({ andrewId, program: "BIDA" })) };
  const t0 = performance.now();
  const r = P.idListOfCommand(`move ${ids.join(" ")} to 95-703`, many.students);
  assert.ok(performance.now() - t0 < 100, `${Math.round(performance.now() - t0)} ms`);
  assert.deepEqual([r.intents.length, r.intents[39]], [40, { kind: "move", andrewId: "x00000040", course: "95-703", to: null }]);
  // planned like one student each: x00000003 takes C's one seat, x00000004 finds no section left (A full, C now full)
  const p = plan(P.idListOfCommand("move x00000003, x00000004 to a different section of 95-703", S).intents);
  assert.deepEqual(brief(p), [["x00000003", "move", "95-703 B", "95-703 C", false]]);
  assert.deepEqual(p.skipped.map((k) => k.student), ["x00000004"]);
});

test("round 8.2: listIntentsOf reads a group form's 'for <ids>' once per ID; one student or a name is resolveIntentStudents' job", () => {
  const [ds] = world();
  const S = ds.students;
  const g = (q) => P.parseGroupCommand(q, PROGRAMS);
  assert.deepEqual(P.listIntentsOf(g("drop 95-891 for x00000003 and x00000004"), S), {
    intents: [
      { kind: "drop_requirement", course: "95-891", andrewId: "x00000003" },
      { kind: "drop_requirement", course: "95-891", andrewId: "x00000004" },
    ],
    unknown: [],
  });
  assert.deepEqual(P.listIntentsOf(g("put x00000003, x00000004 in 95-703 A even if it's full"), S).intents.map((it) => [it.kind, it.andrewId, it.to]), [["override_capacity", "x00000003", "95-703 A"], ["override_capacity", "x00000004", "95-703 A"]]);
  assert.deepEqual(P.listIntentsOf(g("add 93-801 back for x00000001 & x00000002"), S).intents.map((it) => [it.kind, it.andrewId, it.course]), [["add_requirement", "x00000001", "93-801"], ["add_requirement", "x00000002", "93-801"]]);
  assert.deepEqual(P.listIntentsOf(g("put x00000003 and zz0009 back in 95-891 A"), S), { intents: [{ kind: "add_requirement", andrewId: "x00000003", course: "95-891", to: "95-891 A" }], unknown: ["zz0009"] });
  for (const q of ["drop 95-891 for x00000003", "waive 95-891 for Alan Turing", "drop 93-861 for every MAM student", "fix all the time conflicts in BIDA"]) {
    assert.equal(P.listIntentsOf(g(q), S), null, q);
  }
  // planned per student: both drops are red rows
  assert.deepEqual(brief(plan(P.listIntentsOf(g("drop 95-891 for x00000003 and x00000004"), S).intents)), [["x00000003", "drop", null, null, true], ["x00000004", "drop", null, null, true]]);
});

test("round 8.2: a typed source section is checked on the running plan: a student elsewhere is skipped with where they are", () => {
  const [ds] = world();
  const S = ds.students;
  // the intent keeps it; an older stored intent without it still parses; one in another shape does not
  const moveFrom = { kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 C", from: "95-703 B" };
  assert.deepEqual(P.parseAskIntents([moveFrom]), [moveFrom]);
  assert.deepEqual(P.parseAskIntents([{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 C" }]), [{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 C" }]);
  assert.equal(P.parseAskIntents([{ ...moveFrom, from: "B" }]), null);
  assert.equal(P.parseAskIntents([{ kind: "place", andrewId: "x00000003", course: "95-891", to: "95-891 A", from: "95-891 A" }])[0].from, undefined, "only a move carries it");
  // the strict parser's typed letter becomes the intent's; no letter, none
  assert.deepEqual(P.intentOfCommand(A.parseChangeCommand("move x00000003 from 95-703 A to C"), S), { intent: { ...moveFrom, from: "95-703 A" } });
  assert.deepEqual(P.intentOfCommand(A.parseChangeCommand("move x00000003 95-703 to C"), S), { intent: { kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 C" } });
  // elsewhere: skipped with where they are; in it: the row as before
  const wrong = plan([{ ...moveFrom, from: "95-703 A" }]);
  assert.deepEqual([wrong.rows, wrong.skipped.map((k) => [k.student, k.course, k.reason])], [[], [["x00000003", "95-703", "x00000003 is in 95-703 B, not 95-703 A"]]]);
  assert.equal(P.planIntro(wrong), "Nothing to apply: x00000003 is in 95-703 B, not 95-703 A.");
  assert.deepEqual(brief(plan([moveFrom])), [["x00000003", "move", "95-703 B", "95-703 C", false]]);
  // still waiting for a section of it, or not in the plan at all (the change's own words)
  assert.deepEqual(plan([{ kind: "move", andrewId: "x00000003", course: "95-891", to: "95-891 A", from: "95-891 A" }]).skipped.map((k) => k.reason), ["x00000003 is not in 95-891 A (95-891 still needs a section)"]);
  assert.deepEqual(plan([{ kind: "move", andrewId: "x00000003", course: "93-801", to: "93-801 A", from: "93-801 A" }]).skipped.map((k) => k.reason), ["93-801 is not in x00000003's plan this term."]);
  // on the working copy: once the first row has moved x00000003 to C, a second "from B" finds them in C
  const twice = plan([moveFrom, { ...moveFrom, to: "95-703 A" }]);
  assert.deepEqual([brief(twice), twice.skipped.map((k) => k.reason)], [[["x00000003", "move", "95-703 B", "95-703 C", false]], ["x00000003 is in 95-703 C, not 95-703 B"]]);
  // an ID list: each student checked alone; the follow-up keeps the check
  const list = P.parseIdListCommand("move x00000001, x00000003 and x00000004 from 95-703 B to C", S).intents;
  assert.deepEqual(list.map((it) => it.from), ["95-703 B", "95-703 B", "95-703 B"]);
  const p = plan(list);
  assert.deepEqual(brief(p), [["x00000003", "move", "95-703 B", "95-703 C", false]]);
  assert.deepEqual(p.skipped.map((k) => [k.student, k.reason]), [["x00000001", "x00000001 is in 95-703 A, not 95-703 B"], ["x00000004", "95-703 C is full (1 / 1); a section can't go over its max."]]);
  assert.deepEqual(P.refineIntents(list, "not x00000004", PROGRAMS).map((it) => [it.andrewId, it.from]), [["x00000001", "95-703 B"], ["x00000003", "95-703 B"]]);
});

// ---------- round 8.2 fix (review findings 1 and 6): IDs with no digit, ";", a trailing comma; a section is no ID ----------
/** The fixture with made-up Andrew IDs that hold no digit, as many real ones do: x00000003 is "qzx", x00000004 "wvut". */
function digitless() {
  const swap = (id) => ({ x00000003: "qzx", x00000004: "wvut" })[id] ?? id;
  const [ds, a, u] = world();
  ds.students = ds.students.map((s) => ({ ...s, andrewId: swap(s.andrewId) }));
  return { ds, assignments: a.map(([id, ...r]) => [swap(id), ...r]), unplaced: u.map(([id, ...r]) => [swap(id), ...r]) };
}

test("round 8.2 fix (finding 1): a list of IDs with no digit reads as one when an ID is in scope; the rest are named one by one", () => {
  const { ds, assignments, unplaced } = digitless();
  const S = ds.students;
  // the review's sentences (its two digitless IDs are qzx and wvut here), with and without a digit ID among them
  assert.deepEqual(A.parseIdList("Move qzx and wvut from 95-703 B to C", S), { ids: ["qzx", "wvut"], course: "95-703", to: "95-703 C", from: "95-703 B" });
  assert.deepEqual(A.parseIdList("Move qzx, wvut, and x00000001 from 95-703 B to C", S)?.ids, ["qzx", "wvut", "x00000001"]);
  assert.deepEqual(A.idListOf("qzx and wvut", S), ["qzx", "wvut"]);
  assert.deepEqual(P.idListOfCommand("swap 95-703 to 95-891 A for qzx and wvut", S).intents.map((it) => [it.kind, it.andrewId, it.to]), [["switch", "qzx", "95-891 A"], ["switch", "wvut", "95-891 A"]]);
  assert.deepEqual(P.listIntentsOf(P.parseGroupCommand("drop 95-891 for qzx & wvut", PROGRAMS), S).intents.map((it) => it.andrewId), ["qzx", "wvut"]);
  // planned like any list: one seat in C, so the second is skipped as full on the running count
  const p = plan(P.parseIdListCommand("move qzx and wvut from 95-703 B to C", S).intents, { ds, assignments, unplaced });
  assert.deepEqual([brief(p), p.skipped.map((k) => [k.student, k.reason])], [[["qzx", "move", "95-703 B", "95-703 C", false]], [["wvut", "95-703 C is full (1 / 1); a section can't go over its max."]]]);
  // a piece the scope doesn't have comes back alone, digit or not
  assert.deepEqual(P.parseIdListCommand("move qzx, nobodyq and wvut from 95-703 B to C", S).unknown, ["nobodyq"]);
  assert.deepEqual(P.parseIdListCommand("move qzx, zz0009 and wvut from 95-703 B to C", S).unknown, ["zz0009"]);
  // without a scope, or with none of the pieces in it, IDs with no digit are no list (ordinary words never become one)
  assert.equal(A.parseIdList("Move qzx and wvut from 95-703 B to C"), null);
  for (const q of ["move these and those from 95-703 B to C", "move nobodyq, nobodyz from 95-703 B to C"]) assert.equal(A.parseIdList(q, S), null, q);
  assert.equal(A.idListOf("these and those", S), null);
  // names stay one "who": spaces alone split only IDs that hold a digit, even when a word of the name is someone's
  // Andrew ID; a whole name in its "Last, First" form is one student
  const withAda = [...S, { andrewId: "ada", program: "BIDA", name: "Ada Byron" }, { andrewId: "alan", program: "BIDA", name: "Alan Kay" }];
  for (const who of ["Ada Lovelace and Grace Hopper", "Ada Lovelace", "qzx wvut", "Turing, Alan"]) assert.equal(A.idListOf(who, withAda), null, who);
  assert.equal(A.resolveStudent("Turing, Alan", withAda).student.andrewId, "wvut");
  assert.equal(A.parseIdList("move Ada Lovelace and Grace Hopper from 95-703 A to B", withAda), null);
  assert.deepEqual(A.parseIdList("move ada, wvut from 95-703 B to C", withAda)?.ids, ["ada", "wvut"]);
});

test("round 8.2 fix (finding 1): ';' between IDs and a trailing comma before the source or target read as the same list", () => {
  const ids = ["x00000001", "x00000002", "x00000003"];
  for (const q of [
    "move x00000001; x00000002; x00000003 from 95-703 A to B",
    "move x00000001;x00000002 ; x00000003 from 95-703 A to B",
    "move x00000001, x00000002, and x00000003, from 95-703 A to B",
    "move x00000001, x00000002, x00000003, 95-703 A to B",
    "move x00000001; x00000002 and x00000003, to 95-703 B",
  ]) {
    assert.deepEqual(A.parseIdList(q)?.ids, ids, q);
  }
  assert.deepEqual(A.idListOf("x00000001; x00000002,"), ["x00000001", "x00000002"]);
  // an empty piece is no list
  for (const q of ["move x00000001,, x00000002 from 95-703 A to B", "move ; x00000001 x00000002 from 95-703 A to B"]) assert.equal(A.parseIdList(q), null, q);
});

test("round 8.2 fix (finding 6): a section letter (A1, B2, C) is never read as an Andrew ID", () => {
  const [ds] = world();
  const S = ds.students;
  // the review's sentence: x00000003 and "A1" were a list of two, and the typed source was dropped
  assert.equal(A.parseIdList("move x00000003 A1 to 95-703 C", S), null);
  assert.equal(A.idListCommandOf("move x00000003 A1 to 95-703 C", S), null);
  for (const who of ["x00000003 A1", "x00000003, B2", "x00000003 and C", "x00000003 x00000004 B2", "a1 b2"]) assert.equal(A.idListOf(who, S), null, who);
  // an ID that only starts like a section is still an ID
  assert.deepEqual(A.idListOf("x00000003, b123", S), ["x00000003", "b123"]);
  assert.deepEqual(A.idListOf("x00000003 ab1", S), ["x00000003", "ab1"]);
});

test("round 8.2 fix: lists with no digit stay fast: 40 IDs, junk after them, and long runs of spaces, each in under 100 ms", () => {
  const letters = (i) => String.fromCharCode(97 + Math.floor(i / 26)) + String.fromCharCode(97 + (i % 26));
  const ids = Array.from({ length: 40 }, (_, i) => `qz${letters(i)}`);
  const S = ids.map((andrewId) => ({ andrewId, program: "BIDA" }));
  const timed = (fn, label) => {
    const t0 = performance.now();
    const r = fn();
    const ms = performance.now() - t0;
    assert.ok(ms < 100, `${label} took ${Math.round(ms)} ms`);
    return r;
  };
  const oxford = `${ids.slice(0, -1).join(", ")}, and ${ids[39]}`;
  assert.equal(timed(() => P.parseIdListCommand(`move ${oxford} from 95-703 B to C`, S), "40 IDs").intents.length, 40);
  assert.equal(timed(() => P.parseIdListCommand(`move ${ids.join(" ;  ")}   from   95-703 B    to C`, S), "many spaces").intents.length, 40);
  assert.equal(timed(() => P.idListOfCommand(`swap 95-703 to 95-891 A for ${ids.join(" and ")}`, S), "a strict form's who").intents.length, 40);
  // none of these is a list: each fails fast
  for (const q of [
    `move ${ids.join(", ")} from 95-703 B to C tomorrow`,
    `move ${ids.join(", ")} from 95-703 B`,
    `move ${ids.join(" ")} from 95-703 B to C`,
    `move ${ids.join(",   ")} out of out of 95-703 B to C D`,
    `move ${"word ".repeat(2000)}to 95-703 C`,
    `move ${`${ids.join(", ")} ${" ".repeat(500)}`.repeat(5)} to 95-703 C please thanks now`,
  ]) {
    assert.equal(timed(() => P.parseIdListCommand(q, S), q.slice(-30)), null, q.slice(-30));
    timed(() => P.idListOfCommand(q, S), `strict ${q.slice(-30)}`);
  }
});

test("round 8.2 fix (finding 2): '… even if it's full' reads a source before the target; another course gets one plain sentence", () => {
  const g = (q) => P.parseGroupCommand(q, PROGRAMS);
  // the review's sentence plus "even if it's full": the source is no longer part of the students
  const review = g("Move test0004, test0007, test0022 and test0025 from 90-713 A to 90-714 A even if it's full");
  assert.deepEqual(review, { kind: "override_capacity", andrewId: "test0004, test0007, test0022 and test0025", course: "90-713", to: "90-714 A", from: "90-713 A" });
  assert.equal(P.overMaxAcrossCourses(review), P.overMaxOneCourse("90-713", "90-714 A"));
  assert.equal(P.overMaxOneCourse("90-713", "90-714 A"), "Going over a section's max works only within one course, and 90-714 A is not a section of 90-713. To switch to 90-714, ask without \"even if it's full\": a switch needs a free seat.");
  // within one course: the source and its letter, a bare target letter, "out of", "in" and no word
  const within = { kind: "override_capacity", andrewId: "x00000001 and x00000002", course: "95-703", to: "95-703 C", from: "95-703 A" };
  for (const q of [
    "move x00000001 and x00000002 from 95-703 A to 95-703 C even if it's full",
    "move x00000001 and x00000002 from 95-703 A to C anyway",
    "move x00000001 and x00000002 out of 95-703 A into section C, over the max",
    "move x00000001 and x00000002 in 95-703 A to C regardless",
    "move x00000001 and x00000002 95-703 A to 95-703 C even if it is full",
  ]) {
    assert.deepEqual(g(q), within, q);
    assert.equal(P.overMaxAcrossCourses(g(q)), null, q);
  }
  assert.deepEqual(g("move x00000001 from 95-703 to 95-703 C even if it's full"), { kind: "override_capacity", andrewId: "x00000001", course: "95-703", to: "95-703 C" });
  // no source: as before (the pin above), and a sentence that names no course is no override
  assert.deepEqual(g("put x00000004 in 95-703 A even if it's full"), { kind: "override_capacity", andrewId: "x00000004", course: "95-703", to: "95-703 A" });
  assert.equal(g("put x00000004 in A even if it's full"), null);
  // the source letter is kept per student and checked on the running plan; the stored intent keeps it
  assert.deepEqual(P.listIntentsOf(g("move x00000003 and x00000001 from 95-703 B to 95-703 A even if it's full"), world()[0].students).intents.map((it) => [it.andrewId, it.from]), [["x00000003", "95-703 B"], ["x00000001", "95-703 B"]]);
  const over = { kind: "override_capacity", andrewId: "x00000003", course: "95-703", to: "95-703 A", from: "95-703 B" };
  assert.deepEqual(P.parseAskIntents([over]), [over]);
  const p = plan([over, { ...over, andrewId: "x00000002" }]);
  assert.deepEqual(brief(p), [["x00000003", "override", "95-703 B", "95-703 A", true]]);
  assert.deepEqual(p.skipped.map((k) => [k.student, k.reason]), [["x00000002", "x00000002 is in 95-703 A, not 95-703 B"]]);
  // an intent that crosses courses (from the model or a follow-up) is skipped with the same sentence, never planned
  const cross = plan([{ kind: "override_capacity", andrewId: "x00000003", course: "95-703", to: "95-891 A" }]);
  assert.deepEqual([cross.rows, cross.skipped.map((k) => k.reason)], [[], [P.overMaxOneCourse("95-703", "95-891 A")]]);
});

test("round 8.2 fix (finding 2): the override form's source keeps it fast on long lists and junk", () => {
  const ids = Array.from({ length: 40 }, (_, i) => `x${String(i + 1).padStart(8, "0")}`);
  for (const q of [
    `move ${ids.join(", ")} from 95-703 B to 95-703 C even if it's full`,
    `move ${ids.join(", ")} from 95-703 B to 95-703 C even if it's full tomorrow`,
    `move ${"word ".repeat(2000)}from 95-703 B to 95-703 C anyway`,
    `move ${ids.join(" ")} in 95-703 in 95-703 in 95-703 B to C over the max over the max`,
  ]) {
    const t0 = performance.now();
    P.parseGroupCommand(q, PROGRAMS);
    assert.ok(performance.now() - t0 < 100, `${q.slice(-40)} took ${Math.round(performance.now() - t0)} ms`);
  }
});

// ---------- issue #114: Ask reads a shared room as one class ----------
test("issue #114: a move into, an 'even if it's full' into and an 'add back into' the empty side of a full shared room read the pair's seats", () => {
  const mw5 = [{ days: "MW", start: 1020, end: 1100 }];
  const [ds, a, u] = world();
  ds.sections.push(
    { course: "95-452", section: "A", title: "Small", units: 12, mini: "F", meetings: mw5, capacity: 3, enrolled: 2, room: "HBH 1206" },
    { course: "95-752", section: "A", title: "Big", units: 12, mini: "F", meetings: mw5, capacity: 35, enrolled: 51, room: "HBH 1206" },
  );
  const unplaced = [...u, ["x00000001", "95-452", "no seat"]];
  // pins the plan row "has a seat · no conflict" with overCapacity false (2 < 3 alone)
  const move = plan([{ kind: "move", andrewId: "x00000001", course: "95-452", to: "95-452 A" }], { ds, assignments: a, unplaced });
  assert.deepEqual([move.rows, move.skipped], [[], [{ student: "x00000001", course: "95-452", reason: "95-452 A is full (53 / 38, shared with 95-752 A); a section can't go over its max." }]]);
  // pins a non-red "place" for the override intent
  const over = plan([{ kind: "override_capacity", andrewId: "x00000001", course: "95-452", to: "95-452 A" }], { ds, assignments: a, unplaced });
  assert.deepEqual(brief(over), [["x00000001", "override", null, "95-452 A", true]]);
  assert.deepEqual([over.rows[0].overCapacity, over.rows[0].note, over.rows[0].seatsTo, over.rows[0].citations[1]], [
    true,
    "over the max (54 / 38, shared with 95-752 A) · no conflict",
    { key: "95-452 A", before: 53, after: 54, capacity: 38, sharedWith: ["95-752 A"] },
    "95-452 A 53 / 38",
  ]);
  // pins "added back and locked" for a course put back into the full side
  const back = plan([{ kind: "add_requirement", andrewId: "x00000002", course: "95-452", to: "95-452 A" }], { ds, assignments: a, unplaced: u });
  assert.deepEqual([back.rows, back.skipped], [[], [{ student: "x00000002", course: "95-452", reason: "95-452 A is full (53 / 38, shared with 95-752 A); a section can't go over its max" }]]);
  // the plain proposal (ask-auto) carries the pair's seats too
  const st = ds.students.find((s) => s.andrewId === "x00000001");
  ds.sections[ds.sections.length - 1].enrolled = 30; // the pair has 6 seats, the own max 1: the own side, today's numbers
  const p = A.proposeChange(ds, a, unplaced, st, { course: "95-452", to: "95-452 A" }, "v1");
  assert.deepEqual(p.ok && p.proposal.seatsTo, { key: "95-452 A", before: 2, after: 3, capacity: 3 });
  ds.sections[ds.sections.length - 2].capacity = 10; // own 2 / 10 (8 left), pool 42 / 45 (3 left): the pool binds
  ds.sections[ds.sections.length - 1].enrolled = 40;
  const pooled = A.proposeChange(ds, a, unplaced, st, { course: "95-452", to: "95-452 A" }, "v1");
  assert.deepEqual(pooled.ok && [pooled.proposal.seatsTo, pooled.proposal.citations[1]], [{ key: "95-452 A", before: 42, after: 43, capacity: 45, sharedWith: ["95-752 A"] }, "95-452 A 42 / 45"]);
});

test("asksForAnalysis (2026-10-30): questions that want reasoning, not a lookup; a change verb is a change request", () => {
  for (const q of [
    "Which two courses cause the most unplaced requests, and what could the office do about each?",
    "The five MS-DA students who couldn't get 90-777: what are my options for them?",
    "why is 93-861 unplaced for MEIM",
    "which program is in the worst shape?",
    "what should we do about 95-896 being over its max",
    "any suggestions for the MEIM students?",
  ]) assert.ok(P.asksForAnalysis(q), q);
  for (const q of ["who is still unplaced?", "sections 95-896", "how many students took 95-896", "which sections are full", "move test0094 to 95-896 B", "what are the options to move test0094 to 95-896 B", "summary", "which sections are the most full?", "which sections have at least 1 student?", "list sections with at most 5 students", "which section has the most seats left", "how many took 95-896 at least once"]) {
    assert.ok(!P.asksForAnalysis(q), q);
  }
});

// 2026-11-20 (the build plan 3.6: one of, never two): adding back a course of an either-or set the student already
// takes another course of is skipped with the save gate's sentence and the swap that switches instead
test("add back is skipped for a second course of one requirement, with the swap hint", () => {
  const ds = fx.dataset();
  const sec = (course, section, days) => ({ course, section, title: course, units: 6, mini: "F", capacity: 10, maxEnrollment: 10, enrolled: 0, meetings: [{ days, start: 600, end: 680 }] });
  ds.sections.push(sec("90-707", "A", "MW"), sec("90-711", "A", "TR"));
  ds.programs.find((p) => p.name === "BIDA").coreCourses.push("90-707", "90-711");
  ds.placementGroups = [{ id: "stats", courses: ["90-707", "90-711"], programs: [] }];
  const [, a, u] = world();
  const rows = [...a, ["x00000003", "90-711", "90-711 A", false]];
  const reason = "x00000003 already takes 90-711 (90-711 A). 90-707 and 90-711 are one requirement, so a student takes one of them, not two. To switch, drop 90-711 and add 90-707 in one change.";
  const free = plan([{ kind: "add_requirement", andrewId: "x00000003", course: "90-707", to: null }], { ds, assignments: rows, unplaced: u });
  assert.deepEqual(free.rows, []);
  assert.deepEqual(free.skipped.map((k) => k.reason), [`${reason} To switch, ask: swap 90-711 to 90-707 A for x00000003.`]);
  const named = plan([{ kind: "add_requirement", andrewId: "x00000003", course: "90-707", to: "90-707 A" }], { ds, assignments: rows, unplaced: u });
  assert.deepEqual(named.skipped.map((k) => k.reason), [`${reason} To switch, ask: swap 90-711 to 90-707 A for x00000003.`]);
  // with no seat in 90-707, the hint says so
  const full = { ...ds, sections: ds.sections.map((s) => (s.course === "90-707" ? { ...s, enrolled: 10 } : s)) };
  assert.deepEqual(plan([{ kind: "add_requirement", andrewId: "x00000003", course: "90-707", to: null }], { ds: full, assignments: rows, unplaced: u }).skipped.map((k) => k.reason), [`${reason} No section of 90-707 has a seat.`]);
  // the same add for a student who holds neither is added back as before
  assert.deepEqual(brief(plan([{ kind: "add_requirement", andrewId: "x00000004", course: "90-707", to: null }], { ds, assignments: rows, unplaced: u })), [["x00000004", "add", null, null, false]]);
});
