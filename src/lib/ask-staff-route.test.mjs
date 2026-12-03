// node --test src/lib/ask-staff-route.test.mjs — round 8.1, the staff Ask through the REAL route on the in-memory
// Firestore (advisor-fixture.seedWorld, then ask-staff-fixture.seedSharedRoomTerm: a section no program lists, over its
// max only because it shares a room and time with one that is placed in). No model key: every answer comes from the
// stored schedule. Synthetic ids only.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const sf = await import("./ask-staff-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { overMaxSections, overMaxCount, seatSide } = await import("./over-max.ts");
const { serverSummary } = await import("./store.ts");
const P = await import("./ask-plan.ts");
const A = await import("./ask-auto.ts");
const route =await import(new URL("../app/api/assistant/ask/route.ts", import.meta.url).href);

let env;
/** The fixture world with the shared-room term on screen (t1, "Fall 2027", Run #1); its stored summary is the
 *  server's own (serverSummary), as a build or an edit writes it. The stored past year (t3, "Fall 2025") holds the
 *  same dataset and schedule; it is always seeded, since the term list Ask reads is memoized per person for a minute.
 *  `policy` (round 8.2): the run also holds the fixture's 90-713 / 90-714 either/or pair. */
function fresh(opts = {}) {
  env = installTestFirestore(); // clears ANTHROPIC_API_KEY: no model
  fx.seedWorld(env);
  fx.seedPastTerm(env);
  sf.seedSharedRoomPast(env);
  const summary = serverSummary(fx.SUMMARY, sf.sharedRoomDataset({ policy: opts.policy }), sf.sharedRoomAssignments({ policy: opts.policy }), sf.sharedRoomUnplaced());
  sf.seedSharedRoomTerm(env, { summary, ...opts });
  forgetNoAccess(fx.ERIN);
  return env;
}
async function ask(request, { termId = "t1", runId = "r1", versionId = "v1" } = {}) {
  const r = await fx.call(route, "POST", { email: fx.ERIN, body: { request, termId, runId, versionId } }, env);
  assert.equal(r.status, 200, `${request}: ${r.text}`);
  return r.json;
}
const fullLines = (answer) => [...answer.matchAll(/^(\d{2}-\d{3} [A-Z]\d{0,2}): (\d+) \/ (\d+) seats taken(?: \(with ([^)]+)\))?/gm)].map((m) => [m[1], Number(m[2]), Number(m[3]), m[4] ?? null]);

test("POST 'which sections are full' agrees with overMaxSections and the stored summary on the same head", async () => {
  fresh();
  const stored = env.db.read("terms/t1/runs/r1/versions/v1").summary;
  const over = overMaxSections(sf.sharedRoomDataset().sections, sf.sharedRoomAssignments());
  // Builder's decision 4 (2026-11-05): the Dashboard's count is the figure's events, 94-704 A past its own max; the room
  // (seats unknown) is over only through it, so 94-804 A has no seat (the lines show it) but is no event of its own
  assert.equal(stored.overCapacitySections, 1, "the Dashboard's count: 94-704 A past its own max");
  assert.equal(overMaxCount(sf.sharedRoomDataset().sections, sf.sharedRoomAssignments()), stored.overCapacitySections);
  for (const q of ["which sections are full", "any section over its max", "any section over its max?", "which sections are over their max", "is anything over the max"]) {
    const r = await ask(q);
    assert.deepEqual([r.error, r.plan, r.source], [null, null, "rules"], q);
    assert.match(r.answer, /^3 sections at or over the max \(sections sharing a room are counted together\); 1 is over its own max:\n/, q);
    const lines = fullLines(r.answer);
    const overLines = lines.filter(([, load, max]) => load > max);
    // issue #114: 94-704 A is over its own max (2 / 1) as much as the pool (a tie reads as its own); 94-804 A reads the pool
    assert.deepEqual(overLines.map(([key, load, max, w]) => [key, load, max, w]), [["94-704 A", 2, 1, null], ["94-804 A", 32, 31, "94-704 A"]], q);
    assert.deepEqual(overLines.map(([key, load, max]) => [key, load, max]), over.map((s) => [s.key, seatSide(s).load, seatSide(s).capacity]), q);
    assert.equal(lines.filter(([key]) => (sf.sharedRoomDataset().sections.find((s) => `${s.course} ${s.section}` === key)?.enrolled ?? 0) > 1).length, stored.overCapacitySections, q);
  }
});

test("round 8.1 review: a unit-load question is not answered with the full sections; it goes on (no model: the hint)", async () => {
  fresh();
  for (const q of ["which students are over their max units?", "who is over the limit on units?", "Which students are over the maximum number of units?"]) {
    const r = await ask(q);
    if (q.includes("number of")) assert.match(r.answer, /^I can count students/, q);
    else assert.equal(r.answer, P.NO_MODEL_HINT, q);
    assert.deepEqual([r.plan, r.source], [null, "app"], q);
  }
  // a full question that names sections still is one, units or not
  assert.match((await ask("which 12-unit sections are full")).answer, /^3 sections at or over the max \(sections sharing a room are counted together\); 1 is over its own max:\n/);
});

test("round 8.1 review: an 'anyone in <section> move to …' change request is not read as a roster question", async () => {
  fresh();
  for (const q of ["anyone in 95-703 A move to B", "Any BIDA students in 95-703 A, move them to C please", "anyone who is in 95-703 A, put them in C", "Anyone in 95-703 A should be moved to section B."]) {
    const r = await ask(q);
    // no model: the hint that lists the typed change forms (the group move among them), never the section's roster
    assert.deepEqual([r.answer, r.plan, r.source], [P.NO_MODEL_HINT, null, "app"], q);
    assert.ok(!r.answer.includes("test0001"), q);
  }
  const fix = await ask("any conflicts for test0004 fix them");
  assert.deepEqual([fix.answer, fix.plan], [P.NO_MODEL_HINT, null]);
  // the any… questions still answer from the schedule
  assert.match((await ask("anyone in 95-703 A")).answer, /^95-703 A \(TR 9:00 AM–10:20 AM\): 2 students/);
});

test("staff questions about a section no program lists now answer: who is in it, its sections, how many took it", async () => {
  fresh();
  const who = await ask("who is in 94-704 A");
  assert.equal(who.answer, "94-704 A (MW 9:00 AM–10:20 AM): 0 students. 2 of 1 seats taken in all (2 enrolled outside this run). It shares its room and time with 94-804 A: 32 of 31 seats taken together.");
  const secs = await ask("sections 94-704");
  assert.equal(secs.answer, "94-704 this term:\n94-704 A: 2 / 1 seats taken (0 left) · MW 9:00 AM–10:20 AM · mini F");
  const count = await ask("how many students took 94-704");
  assert.equal(count.answer, "Fall 2027 · 94-704: 0 students\n94-704 A: 2 seats taken");
  for (const r of [who, secs, count]) assert.deepEqual([r.error, r.plan, r.source], [null, null, "rules"]);
});

test("a named past term's 'full' counts shared rooms the same way, from that term's stored schedule", async () => {
  fresh();
  const r = await ask("which sections were full in Fall 2025");
  assert.equal(r.answer.split("\n")[0], "3 sections at or over the max in Fall 2025 (sections sharing a room are counted together); 1 is over its own max:");
  assert.deepEqual(fullLines(r.answer).filter(([, l, m]) => l > m).map(([k, l, m, w]) => [k, l, m, w]), [["94-704 A", 2, 1, null], ["94-804 A", 32, 31, "94-704 A"]]);
  const who = await ask("who was in 94-704 A in Fall 2025");
  assert.match(who.answer, /^94-704 A \(MW 9:00 AM–10:20 AM\): 0 students\. 2 of 1 seats taken in all/);
});

// ---------- A2: a student the working run doesn't have ----------
const NOT_IN_RUN = (who) => `I don't see ${who} in Fall 2027, Run #1. Use the Andrew ID, or the name as the student list spells it.`;
const NEWEST = (who) => `${who} is in the newest upload but not in Run #1. Build again to include it.`;
const reads = () => env.db.reads;

test("two datasets: the run is on ds1, the newest upload ds2 has test0099; Ask names the term and the run, and says to build again", async () => {
  fresh({ latest: true });
  // an ID the run has resolves as always (the plan is a version of the run, on ds1)
  const ok = await ask("move test0004 95-703 to C");
  assert.deepEqual(ok.plan.rows.map((r) => [r.student, r.from, r.to]), [["test0004", "95-703 B", "95-703 C"]]);
  // only the newest upload has it, and no plan
  const newer = await ask("move test0099 95-703 to C");
  assert.deepEqual([newer.answer, newer.plan, newer.error], [NEWEST("test0099"), null, null]);
  const nowhere = await ask("move test0098 95-703 to C");
  assert.equal(nowhere.answer, NOT_IN_RUN("test0098"));
  assert.ok(nowhere.answer.startsWith("I don't see test0098 in Fall 2027, Run #1."));
  // every path that names a student: the ID list (together), put, drop, even if full, add back, a different section
  assert.equal(
    (await ask("move test0099, test0098 and test0004 to 95-703 C")).answer,
    `test0099 is in the newest upload but not in Run #1. Build again to include it. ${NOT_IN_RUN("test0098")}`,
  );
  for (const q of ["put test0099 in 95-703 C", "drop 95-703 for test0099", "put test0099 in 95-703 A even if it's full", "add 94-704 back for test0099", "move test0099 to a different section of 95-703"]) {
    const r = await ask(q);
    assert.deepEqual([r.answer, r.plan], [NEWEST("test0099"), null], q);
  }
  // a question about it: the same sentences
  assert.equal((await ask("schedule test0099")).answer, NEWEST("test0099"));
  assert.equal((await ask("what is test0098 taking?")).answer, NOT_IN_RUN("test0098"));
  // Ask never switches to the newest upload: the roster is the run's
  assert.ok(!(await ask("who is in 94-804 A")).answer.includes("test0099"));
  assert.equal(env.db.read("terms/t1/runs/r1").headVersionId, "v1", "nothing was changed");
});

test("round 8.1 review: on a final or archived term, a student only the newest upload has is not told to build again", async () => {
  const keeps = (status) => `test0099 is in the newest upload but not in Run #1, the run this ${status} term keeps.`;
  const words = {
    final: `${keeps("final")} An admin can take it back from final first with Undo final (admin) on Export, then build again.`,
    archived: keeps("archived"),
  };
  for (const status of ["final", "archived"]) {
    fresh({ latest: true });
    env.seed("terms/t1", { ...env.db.read("terms/t1"), status });
    for (const q of ["schedule test0099", "what is test0099 taking?"]) {
      const r = await ask(q);
      assert.deepEqual([r.answer, r.plan, r.error], [words[status], null, null], `${status}: ${q}`);
      assert.ok(!r.answer.includes("Build again"), `${status}: ${q}`);
    }
    // the rest of the sentence is unchanged: a student no upload has gets the plain refusal
    assert.equal((await ask("what is test0098 taking?")).answer, NOT_IN_RUN("test0098"), status);
    // a typed change on that term is refused before any student is looked up, as before
    assert.equal((await ask("move test0099 95-703 to C")).answer, A.finalNoProposals(status), status);
  }
});

test("the newest upload is read with the run's seats, then cached (the refusal path adds none)", async () => {
  fresh({ latest: true });
  const cost = async (q) => {
    const before = reads();
    const r = await ask(q);
    return [reads() - before, r.answer];
  };
  await ask("schedule test0004"); // the term's head state and this term's latest files (withSeatsNow), read once
  const [known, knownAnswer] = await cost("schedule test0004");
  assert.match(knownAnswer, /^test0004 \(Test Student 004\) · BIDA/);
  const [first, firstAnswer] = await cost("schedule test0099");
  const [second, secondAnswer] = await cost("schedule test0098");
  assert.deepEqual([firstAnswer, secondAnswer], [NEWEST("test0099"), NOT_IN_RUN("test0098")]);
  assert.deepEqual([first - known, second - known], [0, 0], `reads: known ${known}, first refusal ${first}, second ${second}`);
});

test("the run built on a dataset derived from the newest upload: the newest is not read again, the plain refusal names the run", async () => {
  fresh({ derived: true });
  const r = await ask("move test0099 95-703 to C");
  assert.equal(r.answer, NOT_IN_RUN("test0099"), "the run's dataset is the newest upload plus the course picks");
});

test("one dataset: the refusal names the term and the run; a named past term's names that term and its run", async () => {
  fresh();
  assert.equal((await ask("move test0098 95-703 to C")).answer, NOT_IN_RUN("test0098"));
  assert.equal((await ask("schedule test0098")).answer, NOT_IN_RUN("test0098"));
  assert.equal((await ask("schedule test0098 in Fall 2025")).answer, "I don't see test0098 in Fall 2025, Run #1.");
  assert.match((await ask("schedule test0004 in Fall 2025")).answer, /^test0004 \(Test Student 004\) · BIDA\n {2}94-804 → 94-804 A/);
});

// ---------- zero-padded IDs (test0004) through every typed form ----------
test("a zero-padded ID resolves through move, put, an ID list, drop … for, even if full, add … back, a different section and fix", async () => {
  fresh();
  const rows = (r) => r.plan?.rows.map((x) => [x.kind, x.student, x.course, x.from, x.to]) ?? r.answer;
  // test0004 is in 95-703 B; A is at its max (2 / 2); C has 5 seats; test0003 still needs 95-703; test0005 has no 95-703
  assert.deepEqual(rows(await ask("move test0004 95-703 to C")), [["move", "test0004", "95-703", "95-703 B", "95-703 C"]]);
  assert.deepEqual(rows(await ask("move TEST0004 95-703 to C")), [["move", "test0004", "95-703", "95-703 B", "95-703 C"]], "any case");
  assert.deepEqual(rows(await ask("move student test0004 from 95-703 B to 95-703 C")), [["move", "test0004", "95-703", "95-703 B", "95-703 C"]]);
  assert.deepEqual(rows(await ask("put test0004 in 95-703 C")), [["move", "test0004", "95-703", "95-703 B", "95-703 C"]]);
  assert.deepEqual(rows(await ask("put test0003 in 95-703 C")), [["place", "test0003", "95-703", null, "95-703 C"]]);
  assert.deepEqual(rows(await ask("move test0003, test0004 to 95-703 C")), [["place", "test0003", "95-703", null, "95-703 C"], ["move", "test0004", "95-703", "95-703 B", "95-703 C"]]);
  assert.deepEqual(rows(await ask("move test0003 and test0004 into 95-703 C")), [["place", "test0003", "95-703", null, "95-703 C"], ["move", "test0004", "95-703", "95-703 B", "95-703 C"]]);
  assert.deepEqual(rows(await ask("drop 95-703 for test0004")), [["drop", "test0004", "95-703", "95-703 B", null]]);
  assert.deepEqual(rows(await ask("put test0004 in 95-703 A even if it's full")), [["override", "test0004", "95-703", "95-703 B", "95-703 A"]]);
  assert.deepEqual(rows(await ask("add 94-704 back for test0004")), [["add", "test0004", "94-704", null, null]]);
  assert.deepEqual(rows(await ask("add 95-703 C back for test0005")), [["add", "test0005", "95-703", null, "95-703 C"]]);
  assert.deepEqual(rows(await ask("put test0005 back in 95-703")), [["add", "test0005", "95-703", null, null]]);
  assert.deepEqual(rows(await ask("move test0004 to a different section of 95-703")), [["move", "test0004", "95-703", "95-703 B", "95-703 C"]]);
  const fix = await ask("fix the conflicts for test0004");
  assert.deepEqual([fix.plan.rows, fix.answer], [[], "Nothing to apply: test0004 has no time conflict in this schedule."]);
  // the name as the list spells it works too; a near miss is not anyone
  assert.deepEqual(rows(await ask("move Test Student 004 95-703 to C")), [["move", "test0004", "95-703", "95-703 B", "95-703 C"]]);
  assert.equal((await ask("move test004 95-703 to C")).answer, NOT_IN_RUN("test004"), "a missing zero is another ID");
});

// ---------- round 8.2 (review §4.2): a list of IDs, with the section the students come from ----------
const REVIEW_SENTENCE = "Move test0004, test0007, test0022 and test0025 from 90-713 A to 90-714 A";
const brief = (r) => r.plan?.rows.map((x) => [x.kind, x.student, x.course, x.from, x.to]) ?? r.answer;
const SWITCHED = ["test0007", "test0022", "test0025"].map((id) => ["switch", id, "90-713", "90-713 A", "90-714 A"]);

test("round 8.2: the review's sentence plans a switch for each student who can make it and skips the other with its reason, never 'I don't see'", async () => {
  fresh({ policy: true });
  for (const q of [
    REVIEW_SENTENCE,
    "Move test0004, test0007, test0022, and test0025 from 90-713 A to 90-714 A",
    "please move the students test0004 test0007 test0022 & test0025 out of 90-713 A into 90-714 A.",
    "move test0004 + test0007 + test0022 + test0025 90-713 A to 90-714 A",
  ]) {
    const r = await ask(q);
    assert.ok(!r.answer.includes("I don't see"), q);
    assert.deepEqual([r.error, r.source], [null, "rules"], q);
    // one row or one skip per student, in the order typed: test0004's 95-703 B (TR 13:00) overlaps 90-714 A (TR 12:30)
    assert.deepEqual(brief(r), SWITCHED, q);
    assert.deepEqual(r.plan.skipped.map((k) => [k.student, k.course, k.reason]), [["test0004", "90-713", "90-714 A clashes with 95-703 B in this student's week."]], q);
    assert.equal(r.plan.rows.length + r.plan.skipped.length, sf.POLICY_IDS.length, q);
    for (const row of r.plan.rows) {
      assert.deepEqual(row.actions, [{ kind: "drop", andrewId: row.student, course: "90-713" }, { kind: "place", andrewId: row.student, course: "90-714", to: "90-714 A" }], q);
    }
    assert.equal(r.answer, "Here is the plan: 3 course switches · 1 skipped. Nothing changes until you press Apply.", q);
    // the intents the version keeps for the undo: one per student, of the course they hold
    assert.deepEqual(r.plan.intents.map((it) => [it.kind, it.andrewId, it.course, it.to]), sf.POLICY_IDS.map((id) => ["move", id, "90-713", "90-714 A"]), q);
  }
  assert.equal(env.db.read("terms/t1/runs/r1").headVersionId, "v1", "a plan is not a change");
});

test("round 8.2: a list in a one-student or group form is one plan, one row per ID: swap, drop, even if full, add back, a different section, fix", async () => {
  fresh({ policy: true });
  assert.deepEqual(brief(await ask("swap 90-713 to 90-714 A for test0007, test0022 and test0025")), SWITCHED);
  assert.deepEqual(brief(await ask("drop 95-703 for test0003 and test0004")), [["drop", "test0003", "95-703", null, null], ["drop", "test0004", "95-703", "95-703 B", null]]);
  // 95-703 A is at its max (2 / 2): both rows go over it, in red, on the running count
  const over = await ask("put test0003, test0004 in 95-703 A even if it's full");
  assert.deepEqual(brief(over), [["override", "test0003", "95-703", null, "95-703 A"], ["override", "test0004", "95-703", "95-703 B", "95-703 A"]]);
  assert.deepEqual(over.plan.rows.map((x) => [x.note, x.red]), [["over the max (3 / 2) · no conflict", true], ["over the max (4 / 2) · no conflict", true]]);
  assert.deepEqual(brief(await ask("add 94-704 back for test0005 & test0006")), [["add", "test0005", "94-704", null, null], ["add", "test0006", "94-704", null, null]]);
  // the best open section, each on the running count: test0003 (unplaced) takes B (39 seats left), test0004 (in B) C
  assert.deepEqual(brief(await ask("move test0003, test0004 to a different section of 95-703")), [["place", "test0003", "95-703", null, "95-703 B"], ["move", "test0004", "95-703", "95-703 B", "95-703 C"]]);
  // each student's own answer: nobody here has a clash, and each is said so by ID
  const fix = await ask("fix the conflicts for test0004 and test0005");
  assert.deepEqual(fix.plan.skipped.map((k) => [k.student, k.reason]), [["test0004", "test0004 has no time conflict in this schedule"], ["test0005", "test0005 has no time conflict in this schedule"]]);
  assert.equal(fix.answer, "Nothing to apply. 2 students were skipped (reasons below).");
  assert.equal(env.db.read("terms/t1/runs/r1").headVersionId, "v1", "plans are not changes");
});

test("round 8.2: an ID the run doesn't have, inside a list, is named alone; nothing of the list is planned until it is right", async () => {
  fresh({ policy: true });
  for (const q of [
    "move test0007, test0098 and test0022 from 90-713 A to 90-714 A",
    "move test0007, test0098, and test0022 to 90-714 A",
    "swap 90-713 to 90-714 A for test0007 and test0098",
    "drop 95-703 for test0004, test0098",
    "put test0004 & test0098 in 95-703 A even if it's full",
    "add 94-704 back for test0098 and test0005",
    "fix the conflicts for test0098 and test0004",
    "move test0098, test0004 to a different section of 95-703",
  ]) {
    const r = await ask(q);
    assert.deepEqual([r.answer, r.plan], [NOT_IN_RUN("test0098"), null], q);
  }
  // two of them: each named, and still never the list as one student
  const two = await ask("move test0007, test0098, test0022, and test0097 from 90-713 A to 90-714 A");
  assert.equal(two.answer, NOT_IN_RUN("test0098 and test0097"));
  // the same unknown ID typed twice is named once
  assert.equal((await ask("drop 95-703 for test0098, test0004 and TEST0098")).answer, NOT_IN_RUN("test0098"));
});

test("round 8.2: the section a request says the students are in is checked: one elsewhere is skipped with where they are", async () => {
  fresh({ policy: true });
  // test0001 and test0002 are in 95-703 A, test0004 in B; C has 5 seats
  const list = await ask("move test0001, test0002 and test0004 from 95-703 A to C");
  assert.deepEqual(brief(list), [["move", "test0001", "95-703", "95-703 A", "95-703 C"], ["move", "test0002", "95-703", "95-703 A", "95-703 C"]]);
  assert.deepEqual(list.plan.skipped.map((k) => [k.student, k.reason]), [["test0004", "test0004 is in 95-703 B, not 95-703 A"]]);
  assert.deepEqual(list.plan.intents.map((it) => it.from), ["95-703 A", "95-703 A", "95-703 A"], "the version keeps the check for a follow-up");
  // one student, the strict form: the same check and sentence; the right section still moves (the pin above)
  assert.equal((await ask("move test0004 from 95-703 A to 95-703 C")).answer, "Nothing to apply: test0004 is in 95-703 B, not 95-703 A.");
  assert.deepEqual(brief(await ask("move student test0004 from 95-703 B to 95-703 C")), [["move", "test0004", "95-703", "95-703 B", "95-703 C"]]);
  // the review's sentence names the right section, so nobody is skipped for it
  assert.ok(!(await ask(REVIEW_SENTENCE)).plan.skipped.some((k) => / is in .*, not /.test(k.reason)));
  // a follow-up keeps it: dropping one student re-plans the rest with the same check
  const again = await fx.call(route, "POST", { email: fx.ERIN, body: { request: "not test0002", termId: "t1", runId: "r1", versionId: "v1", plan: { id: list.plan.id, intents: list.plan.intents } } }, env);
  assert.deepEqual(again.json.plan.skipped.map((k) => [k.student, k.reason]), [["test0004", "test0004 is in 95-703 B, not 95-703 A"]]);
  assert.deepEqual(brief(again.json), [["move", "test0001", "95-703", "95-703 A", "95-703 C"]]);
});

// ---------- round 8.2 fix (review finding 1): Andrew IDs with no digit, ";" and a trailing comma ----------
const sw = (id) => ["switch", id, "90-713", "90-713 A", "90-714 A"];

test("round 8.2 fix: a list of Andrew IDs with no digit plans one row per student, never 'I don't see <the whole list>'", async () => {
  fresh({ policy: true });
  // the review's run, its jdoe and asmith made up here as qzx and wvut: real Andrew IDs often have no digit
  fx.renameStudents(env, { test0007: "qzx", test0022: "wvut" });
  assert.deepEqual(brief(await ask("move qzx from 90-713 A to 90-714 A")), [sw("qzx")], "one ID worked already");
  assert.deepEqual(brief(await ask("Move qzx and wvut from 90-713 A to 90-714 A")), [sw("qzx"), sw("wvut")]);
  assert.deepEqual(brief(await ask("Move qzx, wvut, and test0025 from 90-713 A to 90-714 A")), [sw("qzx"), sw("wvut"), sw("test0025")]);
  assert.deepEqual(brief(await ask("swap 90-713 to 90-714 A for qzx and wvut")), [sw("qzx"), sw("wvut")]);
  assert.deepEqual(brief(await ask("add 94-704 back for qzx & wvut")), [["add", "qzx", "94-704", null, null], ["add", "wvut", "94-704", null, null]]);
  // an ID the run doesn't have is named alone; words that name nobody stay one "who", as before
  assert.equal((await ask("move qzx, nobodyq and wvut from 90-713 A to 90-714 A")).answer, NOT_IN_RUN("nobodyq"));
  assert.equal((await ask("move these and those from 90-713 A to 90-714 A")).answer, NOT_IN_RUN("these and those"));
  assert.equal(env.db.read("terms/t1/runs/r1").headVersionId, "v1", "plans are not changes");
});

test("round 8.2 fix: ';' between the IDs and a trailing comma before 'from' read as the list they are", async () => {
  fresh({ policy: true });
  const t4 = [["test0004", "90-713", "90-714 A clashes with 95-703 B in this student's week."]];
  const semi = await ask("move test0004; test0007 from 90-713 A to 90-714 A");
  assert.deepEqual([brief(semi), semi.plan.skipped.map((k) => [k.student, k.course, k.reason])], [[sw("test0007")], t4]);
  const comma = await ask("move test0004, test0007, and test0022, from 90-713 A to 90-714 A");
  assert.deepEqual([brief(comma), comma.plan.skipped.map((k) => [k.student, k.course, k.reason])], [[sw("test0007"), sw("test0022")], t4]);
  for (const r of [semi, comma]) assert.ok(!r.answer.includes("I don't see"));
});

test("round 8.2 fix (findings 4 and 9): API_CONTRACT's list paragraph quotes the reply the route gives and says the list waits on the run", async () => {
  const { readFileSync } = await import("node:fs");
  const doc = readFileSync(new URL("../../docs/API_CONTRACT.md", import.meta.url), "utf8").replace(/\s+/g, " ");
  const at = doc.indexOf("unknown IDs each named once");
  assert.ok(at > 0, "the list paragraph");
  const para = doc.slice(at, doc.indexOf("more than 50 IDs", at));
  const quoted = /`"(I don't see [^`]+)"`/.exec(para)?.[1];
  assert.equal(quoted, P.NOT_IN_TERM("<id> and <id>", { term: "<term>", run: "<n>" }));
  assert.match(para, /until every ID is in the run\b/);
  assert.ok(!para.includes("in this term"), "the round 8 wording is gone from it");
  // filled in, it is what the route answers (the review's probe)
  fresh({ policy: true });
  const r = await ask("move test0007, test0098, test0022, and test0097 from 90-713 A to 90-714 A");
  assert.equal(r.answer, quoted.replace("<id> and <id>", "test0098 and test0097").replace("<term>", "Fall 2027").replace("<n>", "1"));
});

test("round 8.2 fix (finding 3): one ID with 'out of' or 'in' before its section plans its switch, as a list of two does", async () => {
  fresh({ policy: true });
  for (const q of ["move test0007 out of 90-713 A into 90-714 A", "move test0007 in 90-713 A to 90-714 A", "move test0007 from 90-713 A to 90-714 A"]) {
    const r = await ask(q);
    assert.deepEqual([brief(r), r.plan.intents], [[sw("test0007")], [{ kind: "move", andrewId: "test0007", course: "90-713", to: "90-714 A", from: "90-713 A" }]], q);
    assert.ok(!r.answer.includes("I don't see"), q);
  }
  // the source is checked the same way: test0004 is in 95-703 B
  assert.equal((await ask("move test0004 out of 95-703 A into 95-703 C")).answer, "Nothing to apply: test0004 is in 95-703 B, not 95-703 A.");
});

test("round 8.2 fix (finding 2): '… from <section> to <section> even if it's full' plans within a course and says plainly why not across", async () => {
  fresh({ policy: true });
  // the review's sentence plus "even if it's full": every ID is in the run, and 90-714 is another course
  for (const q of [`${REVIEW_SENTENCE} even if it's full`, "move test0007 and test0098 from 90-713 A to 90-714 A anyway"]) {
    const r = await ask(q);
    assert.deepEqual([r.answer, r.plan, r.error], [P.overMaxOneCourse("90-713", "90-714 A"), null, null], q);
    assert.ok(!r.answer.includes("I don't see"), q);
  }
  // within 95-703: C has 5 seats, so the review's second sentence plans two plain moves, as it did without the source
  const rows = (r) => r.plan.rows.map((x) => [x.kind, x.student, x.from, x.to, x.red]);
  const two = [["move", "test0001", "95-703 A", "95-703 C", false], ["move", "test0002", "95-703 A", "95-703 C", false]];
  assert.deepEqual(rows(await ask("move test0001 and test0002 from 95-703 A to 95-703 C even if it's full")), two);
  assert.deepEqual(rows(await ask("move test0001 and test0002 to 95-703 C even if it's full")), two);
  // into a full section (A is 2 / 2): the red row over the max; the typed source is checked per student
  assert.deepEqual(rows(await ask("move test0004 from 95-703 B to 95-703 A even if it's full")), [["override", "test0004", "95-703 B", "95-703 A", true]]);
  const checked = await ask("move test0001 and test0004 from 95-703 A to 95-703 C even if it's full");
  assert.deepEqual([rows(checked), checked.plan.skipped.map((k) => [k.student, k.reason])], [[["move", "test0001", "95-703 A", "95-703 C", false]], [["test0004", "test0004 is in 95-703 B, not 95-703 A"]]]);
  assert.equal(env.db.read("terms/t1/runs/r1").headVersionId, "v1", "plans are not changes");
});

test("2026-10-30: 'full' that describes names, a list or a schedule is not a full-sections question", async () => {
  fresh();
  for (const q of ["list the full names of every BIDA student", "show me the full list of BIDA students", "what is x00000001's full schedule"]) {
    const r = await ask(q);
    assert.ok(!/sections at or over the max/.test(r.answer ?? ""), `${q}: ${r.answer}`);
  }
  for (const q of ["which full-semester sections are full", "which sections are full", "sections that are full list them", "which sections are full details please"]) {
    const r = await ask(q);
    assert.match(r.answer, /^3 sections at or over the max/, q);
  }
});
