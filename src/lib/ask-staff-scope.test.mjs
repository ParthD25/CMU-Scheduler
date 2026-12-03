// node --test src/lib/ask-staff-scope.test.mjs — round 8.1 (A1): the staff Ask sees every section of the term, so a
// section no program lists but that shares a room and time with one that is placed in is counted as the Dashboard
// counts it (over-max.ts: enrolled + placed, shared rooms summed). The advisor views stay as they were. Pure: the
// views are built from ask-staff-fixture.mjs, no routes, no database. Synthetic ids only.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const Q = await import("./advisor-ask.ts");
const T = await import("./ask-terms.ts");
const { scopedView } = await import("./advisor-scope.ts");
const { overMaxSections, overMaxLine, overMaxFigure, overMaxCount, seatSide } = await import("./over-max.ts");
const sf = await import("./ask-staff-fixture.mjs");

const T1 = { id: "t1", name: "Fall 2027", season: "Fall", year: 2027, status: "open" };
const T3 = { id: "t3", name: "Fall 2025", season: "Fall", year: 2025, status: "final" };
const ds = sf.sharedRoomDataset();
const a = sf.sharedRoomAssignments();
const u = sf.sharedRoomUnplaced();
const NOW = T.staffTermView(T1, ds, a, u);
const PAST = T.staffTermView(T3, ds, a, u);
/** The scope the route builds for the term on screen (staff: every program, the Dashboard's loads). */
const staffScope = { programs: ["BIDA"], termName: "Fall 2027", season: "Fall", year: 2027, allPrograms: ["BIDA"], groupLoads: NOW.groupLoads, staff: true };
const staffAsk = (q) => Q.answerFromData(q, NOW.view, staffScope);
const advisorView = scopedView(ds, a, u, ["BIDA"]);
const advisorAsk = (q) => Q.answerFromData(q, advisorView, { programs: ["BIDA"], termName: "Fall 2027", season: "Fall", year: 2027, allPrograms: ["BIDA"] });

/** The "<key>: <load> / <max> seats taken (with …)" lines of a full answer, as [key, load, max, with]. */
const fullLines = (answer) => [...answer.matchAll(/^(\d{2}-\d{3} [A-Z]\d{0,2}): (\d+) \/ (\d+) seats taken(?: \(with ([^)]+)\))?/gm)].map((m) => [m[1], Number(m[2]), Number(m[3]), m[4] ?? null]);

test("the staff view holds every section of the term; the advisor view only the courses the program uses", () => {
  assert.deepEqual(NOW.view.sections.map((s) => s.key), ["94-804 A", "94-704 A", "95-703 A", "95-703 B", "95-703 C"]);
  assert.deepEqual(advisorView.sections.map((s) => s.key), ["94-804 A", "95-703 A", "95-703 B", "95-703 C"], "no program lists 94-704: the advisor view is unchanged");
  assert.deepEqual(scopedView(ds, a, u, ["BIDA"], {}).sections, advisorView.sections, "no option is the advisor view");
  assert.deepEqual(scopedView(ds, a, u, ["BIDA"], { allSections: true }).sections, NOW.view.sections);
  // the rows and students are the same either way: only the sections widen
  assert.deepEqual([NOW.view.students, NOW.view.assignments, NOW.view.unplaced], [advisorView.students, advisorView.assignments, advisorView.unplaced]);
  assert.deepEqual(NOW.groupLoads.get("94-704 A"), { key: "94-704 A", load: 2, groupLoad: 32, capacity: 1, sharedMax: 31, overBy: 1, checkData: false, sharedWith: ["94-804 A"], room: NOW.groupLoads.get("94-704 A").room, roomSeats: 0, ownMax: 1, ownOverBy: 1, roomEvents: [] }); // ownMax: the limit, no typed max on file (PR #131 review, Codex)
});

test("staff 'full' lists 94-804 A at 32 / 31 with 94-704 A, and its over-the-max sections are exactly the Dashboard's", () => {
  const over = overMaxSections(ds.sections, a);
  assert.deepEqual(over.map((s) => [s.key, s.groupLoad, s.sharedMax]), [["94-704 A", 32, 31], ["94-804 A", 32, 31]]);
  // round 9 (QA D1): the pool is held against the shared max, 30 + 1, never "32 / 1"; issue #114: 94-704 A is 1 over its
  // own max (2 / 1) as well as 1 over the pool: a tie reads as its own numbers; 94-804 A (30 / 30 alone) reads the pool.
  // Builder's decision 4 (2026-11-05): the FIGURE is one event, 94-704 A past its own max; the room (seats unknown) is
  // over only through it, so 94-804 A has no seat but is no event, and the answer's second count says "1 is over its
  // own max" to match the Dashboard
  assert.equal(overMaxLine(overMaxFigure(ds.sections, a).over), "1 section over the max: 94-704 A (2 / 1, +1 over)");
  assert.equal(overMaxCount(ds.sections, a), 1);
  const r = staffAsk("which sections are full");
  assert.equal(r.refused, false);
  assert.equal(
    r.answer,
    [
      "3 sections at or over the max (sections sharing a room are counted together); 1 is over its own max:",
      "94-704 A: 2 / 1 seats taken · MW 9:00 AM–10:20 AM · mini F",
      "94-804 A: 32 / 31 seats taken (with 94-704 A) · MW 9:00 AM–10:20 AM · mini F",
      "95-703 A: 2 / 2 seats taken · TR 9:00 AM–10:20 AM · mini F",
    ].join("\n"),
  );
  assert.deepEqual(r.citations, ["94-704 A", "94-804 A", "95-703 A"]);
  // agreement: the lines over their max are overMaxSections, with the same loads
  const lines = fullLines(r.answer);
  assert.deepEqual(
    lines.filter(([, load, max]) => load > max).map(([key, load, max]) => [key, load, max]),
    over.map((s) => [s.key, seatSide(s).load, seatSide(s).capacity]),
  );
  for (const [key, load, , withKeys] of lines) {
    const side = seatSide(NOW.groupLoads.get(key)); // issue #114: the side that binds, its partners only when that is the pool
    assert.equal(load, side.load, key);
    assert.deepEqual(withKeys ? withKeys.split(", ") : [], side.sharedWith, key);
  }
});

test("the 'full' question in more words: over its max, over their max, which sections are over the max (the old words still work)", () => {
  const want = staffAsk("which sections are full").answer;
  for (const q of [
    "any section over its max?",
    "any section over its max",
    "Are any sections over their max?",
    "which sections are over the max",
    "which sections are over the maximum",
    "is anything over the max",
    "sections above capacity",
    "anything over capacity?",
    "over-capacity sections",
    "overcapacity",
    "sections at capacity",
    "no seats left",
    "full",
  ]) {
    assert.equal(staffAsk(q).answer, want, q);
  }
});

test("staff: 'who is in 94-704 A', 'sections 94-704' and 'how many students took 94-704' answer; the advisor's still don't reach it", () => {
  assert.equal(
    staffAsk("who is in 94-704 A").answer,
    "94-704 A (MW 9:00 AM–10:20 AM): 0 students. 2 of 1 seats taken in all (2 enrolled outside this run). It shares its room and time with 94-804 A: 32 of 31 seats taken together.",
  );
  assert.equal(staffAsk("sections 94-704").answer, "94-704 this term:\n94-704 A: 2 / 1 seats taken (0 left) · MW 9:00 AM–10:20 AM · mini F"); // issue #114: its own max binds
  assert.equal(staffAsk("94-804").answer, "94-804 this term:\n94-804 A: 32 / 31 seats taken (with 94-704 A) (0 left) · MW 9:00 AM–10:20 AM · mini F");
  // a section of its own room reads as before
  assert.equal(staffAsk("sections 95-703").answer.split("\n")[1], "95-703 A: 2 / 2 seats taken (0 left) · TR 9:00 AM–10:20 AM · mini F");
  assert.equal(T.courseProgramCount("how many students took 94-704", NOW).answer, "Fall 2027 · 94-704: 0 students\n94-704 A: 2 seats taken");
  assert.match(staffAsk("who is in 94-804 A").answer, /^94-804 A \(MW 9:00 AM–10:20 AM\): 30 students — test0001 \(Test Student 001\), /);
  // the advisor view: 94-704 is not a course their program uses (round 9, QA A13: the reason first). Round 2 review
  // (2026-10-31, #114): their "full" counts the room as their request form does (32 / 31), without naming 94-704 A
  assert.equal(advisorAsk("who is in 94-704 A").answer, "94-704 A isn't one of your students' sections this term, so I can't show it.");
  assert.equal(advisorAsk("sections 94-704").answer, "94-704 isn't a course your programs use this term, so I can't show it.");
  const adv = advisorAsk("which sections are full").answer;
  assert.match(adv, /^2 sections at or over the max:\n94-804 A: 32 \/ 31 seats taken \(with other sections in its room\) \(0 left\)/);
  assert.ok(!adv.includes("94-704"), "the advisor answer never names a section outside their courses");
  assert.equal(advisorAsk("how many seats are left in 94-804 A").answer, "94-804 A: 0 left this term (32 of 31 seats taken, counted with other sections in its room at the same time).");
});

test("a named past term's 'full' counts shared rooms too, and says which term", () => {
  const mention = T.termsInRequest("which sections were full in Fall 2025", [T1, T3], T1);
  const r = T.answerAcrossTerms("which sections were full in Fall 2025", NOW, [PAST], mention);
  assert.equal(r.answer.split("\n")[0], "3 sections at or over the max in Fall 2025 (sections sharing a room are counted together); 1 is over its own max:");
  assert.deepEqual(fullLines(r.answer).filter(([, l, m]) => l > m).map(([k]) => k), ["94-704 A", "94-804 A"]);
  assert.equal(T.scopeForTerm(PAST).groupLoads, PAST.groupLoads);
  // nothing over in that term: said for that term (not "right now"). Issue #114: 94-704 A's 2 seats taken outside the run
  // are over its own max of 1 even with nobody placed, so "nothing over" needs a dataset without them
  const noneDs = { ...ds, sections: ds.sections.map((s) => (s.course === "94-704" ? { ...s, enrolled: 0 } : s)) };
  const empty = T.staffTermView(T3, noneDs, [], []);
  assert.equal(T.answerAcrossTerms("any section over its max in Fall 2025?", NOW, [empty], T.termsInRequest("any section over its max in Fall 2025?", [T1, T3], T1)).answer, "No section is at or over its max in Fall 2025 (sections sharing a room are counted together).");
  assert.equal(Q.answerFromData("full", T.staffTermView(T1, noneDs, [], []).view, { ...staffScope, groupLoads: T.staffTermView(T1, noneDs, [], []).groupLoads }).answer, Q.STAFF_NONE_FULL);
  // with them, the empty term still lists 94-704 A on its own numbers
  assert.equal(Q.answerFromData("full", T.staffTermView(T1, ds, [], []).view, { ...staffScope, groupLoads: T.staffTermView(T1, ds, [], []).groupLoads }).answer.split("\n")[1], "94-704 A: 2 / 1 seats taken · MW 9:00 AM–10:20 AM · mini F");
});

test("when every listed section is over its own max the header has no second count; none over says so; a room event is named", () => {
  // 94-704 A (2 / 1) and 94-804 A (32 / 31 through the pool) listed: one is past its own max, the room is no event
  const noA = a.filter((r) => r[2] !== "95-703 A");
  const v = T.staffTermView(T1, ds, noA, u);
  assert.equal(Q.answerFromData("full", v.view, { ...staffScope, groupLoads: v.groupLoads }).answer.split("\n")[0], "2 sections at or over the max (sections sharing a room are counted together); 1 is over its own max:");
  // every listed section past its own max: nothing to add (94-704 A at 2 / 1 and 95-703 A at 3 / 2, no 94-804 rows)
  const allOwn = T.staffTermView(T1, ds, [...a.filter((r) => r[1] === "95-703"), [a[5][0], "95-703", "95-703 A", false]], u);
  assert.equal(Q.answerFromData("full", allOwn.view, { ...staffScope, groupLoads: allOwn.groupLoads }).answer.split("\n")[0], "2 sections at or over the max (sections sharing a room are counted together):");
  // issue #114: 94-704 A (2 / 1 on its own) is over whatever its room holds, so "none is over" needs it under its max
  const noneDs = { ...ds, sections: ds.sections.map((s) => (s.course === "94-704" ? { ...s, enrolled: 0 } : s)) };
  const atOnly = T.staffTermView(T1, noneDs, a.filter((r) => r[1] !== "94-804"), u);
  assert.equal(Q.answerFromData("full", atOnly.view, { ...staffScope, groupLoads: atOnly.groupLoads }).answer.split("\n")[0], "1 section at or over the max (sections sharing a room are counted together); none is over its own max:");
  // Builder's decision 4: a room past its seats with every section within its own max is one event, said as the room
  const seats = { ...noneDs, sections: noneDs.sections.map((s) => (s.room === "HBH 1002" ? { ...s, roomCapacity: 31, capacity: 40 } : s)) };
  const roomOnly = T.staffTermView(T1, seats, [...a.filter((r) => r[1] === "94-804"), [a[0][0], "94-704", "94-704 A", false], [a[1][0], "94-704", "94-704 A", false]], u);
  assert.equal(overMaxCount(seats.sections, roomOnly.view.assignments), 1);
  assert.equal(
    Q.answerFromData("full", roomOnly.view, { ...staffScope, groupLoads: roomOnly.groupLoads }).answer.split("\n")[0],
    "2 sections at or over the max (sections sharing a room are counted together); none is over its own max, but 1 room is past its seats:",
  );
  assert.equal(Q.overMaxPart(2, 1, 3), "; 2 are over their own max and 1 room is past its seats");
  assert.equal(Q.overMaxPart(1, 2, 1), "; 1 is over its own max and 2 rooms are past their seats");
});

test("A2: an unknown ID in a named term's question names that term and its run; the advisor's refusal is unchanged", () => {
  const past = T.staffTermView(T3, ds, a, u, 4);
  assert.equal(past.run, 4);
  assert.equal(T.scopeForTerm(past).runNumber, 4);
  const q = "schedule test0098 in Fall 2025";
  const r = T.answerAcrossTerms(q, NOW, [past], T.termsInRequest(q, [T1, T3], T1));
  assert.deepEqual([r.answer, r.refused], ["I don't see test0098 in Fall 2025, Run #4.", true]);
  // a view with no run number (built by hand) still names the term
  assert.equal(Q.answerFromData("schedule test0098", NOW.view, { ...staffScope }).answer, "I don't see test0098 in Fall 2027.");
  assert.equal(Q.answerFromData("schedule test0098", NOW.view, { ...staffScope, runNumber: 2 }).answer, "I don't see test0098 in Fall 2027, Run #2.");
  assert.deepEqual(Q.unknownStudentIds("schedule test0098 and TEST0097", NOW.view.students), ["test0098", "TEST0097"]);
  assert.deepEqual(Q.unknownStudentIds("is test0004 with test0098?", NOW.view.students), [], "a known student named: not a refusal");
  assert.equal(advisorAsk("schedule test0098").answer, "I don't see test0098 among the BIDA in Fall 2027 students.");
  // zero-padded IDs resolve in the questions too
  assert.match(staffAsk("schedule TEST0004").answer, /^test0004 \(Test Student 004\) · BIDA\n {2}94-804 → 94-804 A/);
});

test("round 2 docs pass: 'seats left' in a shared room names the room (and its seats when known), never 'its room and time'", () => {
  // the fixture's HBH 1002 has no seats on file: the pool is the sum of the maxes (30 + 1), the room is named alone
  assert.equal(staffAsk("how many seats are left in 94-804 A?").answer, "94-804 A: 0 left this term (32 of 31 seats taken, counted with 94-704 A in HBH 1002 at the same time).");
  // with HBH 1002 at 31 seats the pool is held against the room's seats, and they are said
  const seated = { ...ds, sections: ds.sections.map((s) => (s.room === "HBH 1002" ? { ...s, roomCapacity: 31 } : s)) };
  const v = T.staffTermView(T1, seated, a, u);
  assert.equal(
    Q.answerFromData("how many seats are left in 94-804 A?", v.view, { ...staffScope, groupLoads: v.groupLoads }).answer,
    "94-804 A: 0 left this term (32 of 31 seats taken, counted with 94-704 A in HBH 1002 (31 seats) at the same time).",
  );
  assert.equal(
    Q.factText({ kind: "seats_left", section: "90-401 A1", taken: 11, capacity: 10, sharedWith: ["90-801 A1"], termLabel: "this term" }),
    "90-401 A1: 0 left this term (11 of 10 seats taken, counted with 90-801 A1 in its room at the same time).",
  );
  // the advisor answer counts the room's pool too (integrated review finding 10: the same rule their request is held
  // to), without naming another program's section
  assert.equal(advisorAsk("how many seats are left in 94-804 A?").answer, "94-804 A: 0 left this term (32 of 31 seats taken, counted with other sections in its room at the same time).");
});
