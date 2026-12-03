// node --test src/lib/problems.test.mjs: every problem count opens a table grouped by pattern (the owner's direction,
// 2026-10-29): the groups, their words and the per-run acknowledgements.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import "./ts-resolve.mjs";

const {
  COLUMNS,
  KIND_TITLE,
  ackItemWords,
  acksFromEvents,
  allAcknowledged,
  describeOverlap,
  groupProblems,
  isProblemId,
  ofKind,
  openCount,
  sectionLabel,
  sideToMove,
  overMaxEventGroups,
  isCheckDataGroup,
  CHECK_DATA_WHY,
  roomGroups,
  roomsAccepted,
} = await import("./problems.ts");
const { overMaxFigure } = await import("./over-max.ts");
const { UNMET_MARK, isUnmetReason, unplacedProblemId } = await import("./problem-id.ts");

const TR = { days: "TR", start: 1020, end: 1100 }; // 5:00 PM–6:20 PM
const W = { days: "W", start: 930, end: 1010 }; // 3:30 PM–4:50 PM (a weekday: a Friday overlap is permitted)
const sec = (course, section, title, mini, meetings, extra = {}) => ({ course, section, title, units: 12, mini, meetings, capacity: 0, enrolled: 0, ...extra });
const dataset = {
  sections: [
    sec("94-879", "D2", "Operationalizing AI", "2", [TR, W]),
    sec("94-879", "A", "Operationalizing AI", "1", [TR]),
    sec("95-891", "B", "Intro to AI", "F", [{ days: "TR", start: 570, end: 650 }, W]),
    sec("95-703", "A", "Databases", "F", [{ days: "MW", start: 600, end: 680 }], { capacity: 2 }),
    sec("95-712", "A", "Java", "F", [TR]),
  ],
  students: [
    { andrewId: "s1", program: "MISM", name: "Ada" },
    { andrewId: "s2", program: "MISM" },
    { andrewId: "s3", program: "MSPPM" },
  ],
};
const [D2, A1, B, DB] = dataset.sections;

describe("words", () => {
  test("the column headers the owner specified", () => {
    assert.deepEqual(COLUMNS.conflict, ["Section A", "Section B", "What overlaps"]);
    assert.deepEqual(COLUMNS.unplaced, ["Course", "Why", "Suggested fix"]);
    assert.deepEqual(COLUMNS.over_max, ["Section", "Enrolled / Max", "Why"]);
    assert.equal(KIND_TITLE.conflict, "Time conflicts");
  });
  test("sectionLabel: key, title, mini and meeting times; an unknown key alone", () => {
    assert.equal(sectionLabel(D2, "94-879 D2"), "94-879 D2 (Operationalizing AI, mini 2, TR 5:00 PM–6:20 PM, W 3:30 PM–4:50 PM)");
    assert.equal(sectionLabel(B, "95-891 B"), "95-891 B (Intro to AI, full semester, TR 9:30 AM–10:50 AM, W 3:30 PM–4:50 PM)");
    assert.equal(sectionLabel(undefined, "99-999 Z"), "99-999 Z");
  });
  test("describeOverlap: the shared time, several joined by and, the mini-only prefix, same time when none", () => {
    assert.equal(describeOverlap(D2, B), "mini 2 only: both meet W 3:30 PM–4:50 PM");
    assert.equal(describeOverlap(B, D2), "mini 2 only: both meet W 3:30 PM–4:50 PM");
    const both = sec("x", "1", "", "2", [TR, W]);
    assert.equal(describeOverlap(D2, both), "both meet TR 5:00 PM–6:20 PM and W 3:30 PM–4:50 PM");
    assert.equal(describeOverlap(A1, sec("y", "1", "", "1", [{ days: "R", start: 1050, end: 1200 }])), "both meet R 5:30 PM–6:20 PM");
    assert.equal(describeOverlap(A1, DB), "same time");
    // the owner's rule: mini 1 and mini 2 never meet at once, whatever the clock says
    assert.equal(describeOverlap(A1, D2), "different minis: never at once");
  });
  test("sideToMove: the course with more sections; tie goes to the later key", () => {
    assert.equal(sideToMove(dataset.sections, "94-879 D2", "95-891 B"), "94-879 D2");
    assert.equal(sideToMove(dataset.sections, "95-703 A", "95-891 B"), "95-891 B");
    // 2026-11-20: a Z section is not counted (the engine's clashing_locks_to_release): 1 against 2, not a tie
    const z = [{ course: "A", section: "1" }, { course: "A", section: "Z1" }, { course: "B", section: "1" }, { course: "B", section: "2" }];
    assert.equal(sideToMove(z, "A 1", "B 1"), "B 1");
    assert.equal(sideToMove(z.filter((s) => s.section !== "2"), "B 1", "A 1"), "B 1", "1 against 1: the later key");
  });
  test("ackItemWords", () => {
    assert.equal(ackItemWords("conflict:94-879 D2|95-891 B"), "the time conflict 94-879 D2 · 95-891 B");
    assert.equal(ackItemWords("unplaced:93-861|no seats"), "the 93-861 request");
    assert.equal(ackItemWords("over_max:95-703 A"), "section 95-703 A over the max");
    assert.equal(ackItemWords("over_max:HBH 1202 · 90-777 A1 50/45"), "room HBH 1202 · 90-777 A1 over its seats (50 / 45 seats)");
    assert.equal(ackItemWords("over_max:HBH 1202 · 90-777 A1"), "room HBH 1202 · 90-777 A1 over its seats");
    assert.equal(ackItemWords("warning:x"), "the warning");
    assert.equal(ackItemWords("unplaced"), "the unplaced check");
    assert.equal(ackItemWords("over_capacity"), "the over capacity check");
  });
  test("isProblemId", () => {
    assert.ok(isProblemId("conflict:a|b"));
    assert.ok(!isProblemId("unplaced"));
    assert.ok(!isProblemId("warning:x"), "warnings are never acknowledged, so a warning id is refused");
    assert.ok(!isProblemId(`conflict:${"x".repeat(301)}`));
    assert.ok(!isProblemId(7));
  });
  test("an unplaced id stays under the cap however long the engine's reason runs", () => {
    const reason = `none of the 9 sections fit around this student's other courses — ${"A blocked by 95-891 B, 94-879 D2; ".repeat(12)}`;
    assert.ok(reason.length > 300);
    const [g] = groupProblems({ dataset, assignments: [], unplaced: [["s1", "93-861", reason]] });
    assert.ok(isProblemId(g.id));
    // round 6: 188 characters, "~" and a digest of the whole reason (it was the first 200 characters alone)
    assert.equal(g.id, `unplaced:93-861|${reason.slice(0, 188)}~20c2uai6tc3`);
    // PR 4a.1 (GAP 3): the course has no section in this dataset, so its line can't be worked out again: the whole
    // stored text, marked as the build's (and the run's number when known)
    assert.equal(g.columns[1], `${reason} (at build)`, "the table keeps the whole text");
    const [h] = groupProblems({ dataset, assignments: [], unplaced: [["s1", "93-861", reason]], runNumber: 4 });
    assert.equal(h.columns[1], `${reason} (at build, Run #4)`);
    assert.equal(h.id, g.id, "the id is the stored text either way");
  });
});

describe("groupProblems", () => {
  const conflictRows = (ids) => ids.flatMap((aid) => [[aid, "94-879", "94-879 D2", false], [aid, "95-891", "95-891 B", false]]);
  test("three students in the same clashing pair are one conflict group, whichever student comes first", () => {
    const a = groupProblems({ dataset, assignments: conflictRows(["s1", "s2", "s3"]), unplaced: [] });
    const b = groupProblems({ dataset, assignments: conflictRows(["s3", "s1", "s2"]), unplaced: [] });
    assert.equal(a.length, 1);
    const g = a[0];
    assert.equal(g.id, "conflict:94-879 D2|95-891 B");
    assert.equal(b[0].id, g.id);
    assert.equal(g.kind, "conflict");
    assert.equal(g.title, "94-879 D2 and 95-891 B");
    assert.deepEqual(g.columns, [sectionLabel(D2, "94-879 D2"), sectionLabel(B, "95-891 B"), "mini 2 only: both meet W 3:30 PM–4:50 PM"]);
    assert.equal(g.rows.length, 3);
    // 2026-11-05: the row names the real alternates for the side to move (94-879 has two sections): A, mini 1, fits
    assert.deepEqual(g.rows[0], {
      andrewId: "s1", program: "MISM", name: "Ada", fixHref: "/review#s1/94-879",
      note: "Instead: 94-879 A (mini 1 instead of mini 2, TR/W → TR, different time)",
    });
    assert.deepEqual(g.students.map((s) => s.andrewId), ["s1", "s2", "s3"]);
    assert.equal(g.fixHref, "/review#s1/94-879");
    assert.equal(g.acknowledged, undefined);
  });
  test("a student missing from the dataset still gets a row", () => {
    const [g] = groupProblems({ dataset, assignments: conflictRows(["zz"]), unplaced: [] });
    assert.deepEqual(g.rows[0], { andrewId: "zz", program: "—", fixHref: "/review#zz/94-879", note: "Instead: 94-879 A (mini 1 instead of mini 2, TR/W → TR, different time)" });
  });
  test("unplaced groups by course and reason, with the suggested fix aligned by index", () => {
    const unplaced = [
      ["s1", "93-861", "no section fits"],
      ["s2", "93-861", "no section fits"],
      ["s3", "95-703", "full"],
    ];
    const suggestFix = [
      { kind: "none", text: "" },
      { kind: "move", text: "Move s2 out of 95-703 A", move: { andrewId: "s2", course: "95-703", from: "95-703 A", to: "95-703 B 2" } },
      { kind: "unlock", text: "Unlock a seat" },
    ];
    const groups = groupProblems({ dataset, assignments: [], unplaced, suggestFix });
    assert.deepEqual(groups.map((g) => g.id), ["unplaced:93-861|no section fits", "unplaced:95-703|full"]);
    const [g, h] = groups;
    assert.equal(g.title, "93-861: no section fits");
    assert.deepEqual(g.columns, ["93-861", "no section fits", "Move s2 out of 95-703 A"]);
    assert.deepEqual(g.rows.map((r) => r.fixHref), ["/review#s1", "/review#s2/95-703/95-703%20B%202"]);
    assert.equal(g.rows[0].note, undefined);
    assert.equal(g.rows[1].note, "Move s2 out of 95-703 A");
    assert.deepEqual(h.columns, ["95-703 Databases", "full", "Unlock a seat"]);
    // without suggestFix (the Dashboard)
    assert.equal(groupProblems({ dataset, assignments: [], unplaced })[0].columns[2], "—");
  });
  test("review of #170: \"requirement not met\" rows are one line only when their whole reasons agree, whatever stands in front of the words and however late they differ", () => {
    // the row the build's last step adds (scheduler/engine.py _list_unmet). Its words are one student's own, and a
    // Build page puts the clash of a released locked row in front of them (build-schedule-seed.ts
    // markReleasedUnplaced). Two such rows agreed for the 200 characters an id keeps and differed after, so one line
    // showed the second student under the first one's words
    const FRONT = "95-703 A from the Master sheet clashed with 95-712 A (both meet TR 5:00 PM–6:20 PM) and was not kept; ";
    const HEAD = "requirement not met: this student still needs 95-703 or 94-879, and the build added no course for it.";
    const held = (course) => ` 95-703 and 94-879 are alternatives to ${course}, which the student already takes, so each would be a second course of one requirement.`;
    const one = FRONT + HEAD + held("95-891");
    const two = FRONT + HEAD + held("95-712");
    assert.equal(one.slice(0, 200), two.slice(0, 200), "the two rows agree for 200 characters");
    assert.notEqual(one, two);
    const fix = { kind: "none", text: "Left for a person. The build adds no course for this requirement." };
    const groups = groupProblems({ dataset, assignments: [], unplaced: [["s1", "95-703", one], ["s2", "95-703", two], ["s3", "95-703", one]], suggestFix: [fix, fix, fix] });
    // two lines: s1 and s3 share every word, s2 has its own. Each line shows the words of the students under it
    assert.deepEqual(groups.map((g) => [g.students.map((st) => st.andrewId), g.columns[1], g.columns[2]]), [
      [["s1", "s3"], one, "—"],
      [["s2"], two, "—"],
    ]);
    const [a, b] = groups;
    assert.notEqual(a.id, b.id, "two lines, two ids: the table keys its rows by id and an accept names one");
    for (const [g, reason] of [[a, one], [b, two]]) {
      assert.ok(isProblemId(g.id), g.id);
      assert.equal(g.id, unplacedProblemId("95-703", reason), "the id the server works out from the stored row (store.ts postAudit)");
      assert.match(g.id, /^unplaced:95-703\|.{188}~[0-9a-z]{11}$/, "188 characters of the reason, then a digest of all of it: 200 in all");
      assert.ok(g.id.startsWith(`unplaced:95-703|${reason.slice(0, 188)}~`));
    }
    // accepting one line does not accept the other
    const acked = groupProblems({ dataset, assignments: [], unplaced: [["s1", "95-703", one], ["s2", "95-703", two]], acks: new Map([[a.id, { by: "erin@cmu.edu", at: "2026-11-22T10:00:00.000Z" }]]) });
    assert.deepEqual(Object.fromEntries(acked.map((g) => [g.students[0].andrewId, !!g.acknowledged])), { s1: true, s2: false });
    // rows with the same words are one line again, here the first sentence alone (as a build of round 3 stored the
    // rows of a course whose words differed; the engine keeps every row whole since round 4)
    const cut = groupProblems({ dataset, assignments: [], unplaced: [["s1", "95-703", FRONT + HEAD], ["s2", "95-703", FRONT + HEAD]] });
    assert.deepEqual(cut.map((g) => [g.students.map((st) => st.andrewId), g.columns[1]]), [[["s1", "s2"], FRONT + HEAD]]);
    // first sentences that name different courses, behind a clash long enough to push the difference past character
    // 200: still two lines, each with its own courses
    const LONG = "95-703 A from the Master sheet clashed with 94-879 D2 (mini 2 only: both meet TR 5:00 PM–6:20 PM and W 3:30 PM–4:50 PM) and was not kept; ";
    const needs = (last) => `requirement not met: this student still needs 95-703 or 94-879 or ${last}, and the build added no course for it.`;
    assert.equal((LONG + needs("95-891")).slice(0, 200), (LONG + needs("95-712")).slice(0, 200));
    const apart = groupProblems({ dataset, assignments: [], unplaced: [["s1", "95-703", LONG + needs("95-891")], ["s2", "95-703", LONG + needs("95-712")]] });
    assert.deepEqual(apart.map((g) => [g.students.map((st) => st.andrewId), g.columns[1]]).sort(), [[["s1"], LONG + needs("95-891")], [["s2"], LONG + needs("95-712")]]);
    assert.equal(new Set(apart.map((g) => g.id)).size, 2);
    // a reason of 200 characters or fewer keeps the plain id; round 6: a longer one of any kind gets the digest (it
    // kept its first 200 characters, so two long reasons that agree that far shared an id)
    assert.equal(unplacedProblemId("95-703", HEAD), `unplaced:95-703|${HEAD}`);
    const seat = `none of the 9 sections fit around this student's other courses — ${"A blocked by 95-891 B, 94-879 D2; ".repeat(12)}`;
    assert.equal(unplacedProblemId("93-861", seat), `unplaced:93-861|${seat.slice(0, 188)}~20c2uai6tc3`);
    // the words that mark such a reason are the engine's, with the colon webapi._reports looks for
    assert.equal(UNMET_MARK, "requirement not met:");
    assert.deepEqual([isUnmetReason(HEAD), isUnmetReason(FRONT + HEAD), isUnmetReason(seat), isUnmetReason("requirement not met")], [true, true, false, false]);
    const engine = readFileSync(new URL("../../scheduler/engine.py", import.meta.url), "utf8");
    assert.ok(engine.includes('UNMET = "requirement not met"\n') && engine.includes('text = f"{UNMET}: this student still needs '), "problem-id.ts and the engine use the same words");
    assert.ok(readFileSync(new URL("../../scheduler/webapi.py", import.meta.url), "utf8").includes('if f"{UNMET}:" in u.reason'));
  });
  test("round 6 (review of #170): any two reasons are one line only when they agree whole: long reasons of every kind get the digest, and a reason of 200 characters or fewer keeps its id", () => {
    // two released rows whose own weeks differ (a Build page's clash in front of each, then the seats): they agreed
    // for 223 characters, so they shared an id and one line, which showed s2 under s1's words, and an
    // acknowledgement of one accepted the other (a gen 1 term of the review's harness)
    const FRONT = "90-706 A from the Master sheet clashed with 95-800 A (both meet M 8:00 AM–9:20 AM) and was not kept; ";
    const SEATS = "no seat for this student in 90-706 — A blocked by 95-800 A (locked); B full (39 / 1 in R1 (1 seats)), blocked by ";
    const END = ". No other section of 90-706 fits this student's week; move one of the clashing courses instead.";
    const one = `${FRONT}${SEATS}94-700 B${END}`;
    const two = `${FRONT}${SEATS}90-701 B (an 'either' pick; 90-702 doesn't fit either)${END}`;
    assert.equal(one.slice(0, 200), two.slice(0, 200), "they agree for 200 characters");
    assert.ok(!isUnmetReason(one) && !isUnmetReason(two), "neither is a \"requirement not met\" reason");
    const groups = groupProblems({ dataset, assignments: [], unplaced: [["s1", "90-706", one], ["s2", "90-706", two], ["s3", "90-706", one]] });
    assert.deepEqual(groups.map((g) => [g.students.map((st) => st.andrewId), g.title]), [
      [["s1", "s3"], `90-706: ${one}`],
      [["s2"], `90-706: ${two}`],
    ]);
    const [a, b] = groups;
    for (const [g, reason] of [[a, one], [b, two]]) {
      assert.ok(isProblemId(g.id), g.id);
      assert.equal(g.id, unplacedProblemId("90-706", reason), "the id the server works out from the stored row (store.ts postAudit)");
      assert.ok(g.id.startsWith(`unplaced:90-706|${reason.slice(0, 188)}~`) && g.id.length === "unplaced:90-706|".length + 200, g.id);
    }
    assert.notEqual(a.id, b.id);
    // the id an acknowledgement saved before this change named (the first 200 characters) matches neither row now,
    // so each row asks again once
    const before = `unplaced:90-706|${one.slice(0, 200)}`;
    assert.ok(!groups.some((g) => g.id === before));
    const acked = groupProblems({ dataset, assignments: [], unplaced: [["s1", "90-706", one], ["s2", "90-706", two]], acks: new Map([[a.id, { by: "erin@cmu.edu", at: "2026-11-22T10:00:00.000Z" }]]) });
    assert.deepEqual(Object.fromEntries(acked.map((g) => [g.students[0].andrewId, !!g.acknowledged])), { s1: true, s2: false }, "accepting one line does not accept the other");
    const old = groupProblems({ dataset, assignments: [], unplaced: [["s1", "90-706", one]], acks: new Map([[before, { by: "erin@cmu.edu", at: "2026-11-21T10:00:00.000Z" }]]) });
    assert.equal(old[0].acknowledged, undefined, "the acknowledgement made before asks again");
    // the length where the id changes: 200 characters keep the plain id, 201 get the digest
    for (const n of [1, 199, 200]) assert.equal(unplacedProblemId("90-706", "x".repeat(n)), `unplaced:90-706|${"x".repeat(n)}`, String(n));
    assert.match(unplacedProblemId("90-706", "x".repeat(201)), new RegExp(`^unplaced:90-706\\|x{188}~[0-9a-z]{11}$`));
  });
  test("round 7 (review of #170): a long reason's id never ends inside an emoji: one unit earlier when the 188th and 189th UTF-16 units are its two halves, the same id otherwise", () => {
    const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    const tail = " (10 seats) full (10 / 10); B blocked by 95-703 A (locked). No other section of 95-891 fits this student's week.";
    // the emoji at every place around the cut: its halves at units 187 and 188 (index 186, 187), 188 and 189 (the cut
    // falls between them), 189 and 190
    for (const at of [186, 187, 188]) {
      const reason = `${"r".repeat(at)}\u{1F393}${tail}`;
      const id = unplacedProblemId("95-891", reason);
      const kept = id.slice("unplaced:95-891|".length, id.lastIndexOf("~"));
      assert.ok(!LONE.test(id), `${at}: no half of the emoji`);
      assert.equal(kept, at === 187 ? "r".repeat(187) : reason.slice(0, 188), `${at}: ${kept.length} units kept`);
      assert.equal(id, at === 187 ? `unplaced:95-891|${"r".repeat(187)}~${id.slice(-11)}` : `unplaced:95-891|${reason.slice(0, 188)}~${id.slice(-11)}`);
    }
    // the cut inside the emoji keeps one unit less than the others, and the digest of the whole reason after it
    const split = unplacedProblemId("95-891", `${"r".repeat(187)}\u{1F393}${tail}`);
    assert.equal(split.length, "unplaced:95-891|".length + 199);
    assert.notEqual(split, unplacedProblemId("95-891", `${"r".repeat(187)}\u{1F394}${tail}`), "two reasons that differ in the emoji alone get two ids");
    // a line grouped from that row carries this id, and an acknowledgement of it shows the line as acknowledged
    const reason = `${"r".repeat(187)}\u{1F393}${tail}`;
    const [g] = groupProblems({ dataset, assignments: [], unplaced: [["s1", "95-891", reason]] });
    assert.equal(g.id, split);
    const [acked] = groupProblems({ dataset, assignments: [], unplaced: [["s1", "95-891", reason]], acks: new Map([[split, { by: "erin@cmu.edu", at: "2026-11-23T10:00:00.000Z" }]]) });
    assert.ok(acked.acknowledged);
  });
  test("2026-11-19 (review of #143): a group's Suggested fix is a student's own only when every student with a fix has the same one", () => {
    const unplaced = [
      ["s1", "93-861", "no section fits"],
      ["s2", "93-861", "no section fits"],
      ["s3", "93-861", "no section fits"],
    ];
    const move = (aid) => ({ kind: "move", text: `Move ${aid} out of 95-703 A`, move: { andrewId: aid, course: "95-703", from: "95-703 A", to: "95-703 B" } });
    const unlock = { kind: "unlock", text: "Unlock 95-891 B and re-run" };
    const none = { kind: "none", text: "" };
    const third = (suggestFix) => groupProblems({ dataset, assignments: [], unplaced, suggestFix })[0];
    // two students whose moves differ: the group says so (was: the first student's move), each row keeps its own
    const DIFFERS = "Differs by student. Open the student list to see each fix.";
    const differs = third([move("s1"), move("s2"), none]);
    assert.equal(differs.columns[2], DIFFERS);
    assert.deepEqual(differs.rows.map((r) => r.note), ["Move s1 out of 95-703 A", "Move s2 out of 95-703 A", undefined]);
    assert.equal(third([none, unlock, move("s3")]).columns[2], DIFFERS, "whichever student comes first");
    // the same fix for every student who has one (a student with none does not count): the group shows it
    assert.equal(third([unlock, none, unlock]).columns[2], "Unlock 95-891 B and re-run");
    assert.equal(third([none, none, none]).columns[2], "—");
  });
  test("over_max: one group per section over, overMaxText in column 2, unlocked students first", () => {
    const assignments = [
      ["s1", "95-703", "95-703 A", true],
      ["s2", "95-703", "95-703 A", false],
      ["s3", "95-703", "95-703 A", false],
    ];
    const [g] = groupProblems({ dataset, assignments, unplaced: [] });
    assert.equal(g.id, "over_max:95-703 A");
    assert.equal(g.title, "95-703 A");
    assert.deepEqual(g.columns, [sectionLabel(DB, "95-703 A"), "3 / 2, +1 over", "+1 over the max"]);
    assert.deepEqual(g.rows.map((r) => r.andrewId), ["s2", "s3", "s1"]);
    assert.equal(g.fixHref, "/review#s2/95-703");
    // the figure counts sections over the max, never the students sitting in them (59 sections, not 2,311 students)
    assert.equal(openCount([g], "over_max"), 1);
    assert.equal(openCount(groupProblems({ dataset, assignments, unplaced: [], acks: new Map([["over_max:95-703 A", { by: "e", at: "2026-10-29T12:00:00Z" }]]) }), "over_max"), 0);
  });
  test("warnings come from collapseWarnings with the collapsed count", () => {
    const groups = groupProblems({ dataset, assignments: [], unplaced: [], warnings: ["exemption s1: not a core", "exemption s2: not a core", "The build stopped early"] });
    assert.deepEqual(groups.map((g) => [g.id, g.count, g.columns[0], g.rows.length]), [
      ["warning:exemption …: not a core", 2, "2× exemption …: not a core", 0],
      ["warning:The build stopped early", 1, "The build stopped early", 0],
    ]);
    assert.equal(groups[0].fixHref, "/results");
    assert.equal(openCount(groups, "warning"), 3);
  });
  test("order: conflict, unplaced, over_max, warning; larger groups first inside a kind", () => {
    const assignments = [...conflictRows(["s1"]), ["s2", "95-703", "95-703 A", false], ["s3", "95-703", "95-703 A", false], ["s1", "95-703", "95-703 A", false]];
    const unplaced = [["s1", "93-861", "a"], ["s2", "93-861", "a"], ["s3", "93-862", "b"]];
    const groups = groupProblems({ dataset, assignments, unplaced, warnings: ["w"] });
    assert.deepEqual(groups.map((g) => g.id), [
      "conflict:94-879 D2|95-891 B",
      "unplaced:93-861|a",
      "unplaced:93-862|b",
      "over_max:95-703 A",
      "warning:w",
    ]);
  });
});

describe("the fire limit's transfers (EGM review, 2026-11-11)", () => {
  // a student the build's fire limit moved out of a full room to another section of the course, kept locked there: a
  // flagged row of its own kind in Needs attention, acknowledged like a section past its max (information, not a room
  // overage), one group per pair of sections, while the version still has the student there
  const fire = [
    { andrewId: "s1", course: "95-703", from: "95-703 A", to: "95-712 A", room: "HBH A301", seats: 150, days: "F", start: 660, end: 740, mini: "1", friday: true },
    { andrewId: "s2", course: "95-703", from: "95-703 A", to: null, room: "HBH A301", seats: 150, days: "F", start: 660, end: 740, mini: "1" },
    { andrewId: "s3", course: "95-703", from: "95-703 A", to: "95-712 A", room: "HBH A301", seats: 150, days: "F", start: 660, end: 740, mini: "1" },
  ];
  const rows = [["s1", "95-703", "95-712 A", true], ["s3", "95-703", "95-703 A", true]];
  test("a transferred student still where the fire limit put them is a flagged, acceptable row; one moved since is not", () => {
    const groups = ofKind(groupProblems({ dataset, assignments: rows, unplaced: [["s2", "95-703", "no seat: ..."]], fireLimit: fire }), "fire");
    assert.equal(groups.length, 1);
    const [g] = groups;
    assert.equal(g.id, "fire:95-703 A|95-712 A");
    assert.equal(KIND_TITLE.fire, "Moved by the fire limit");
    assert.deepEqual(COLUMNS.fire, ["Moved from", "Moved to", "Why"]);
    assert.deepEqual(g.rows.map((r) => [r.andrewId, r.note ?? ""]), [["s1", "into a Friday overlap"]]);
    assert.equal(g.columns[2], "HBH A301 was full on F 11:00 AM-12:20 PM (Mini 1) (150 seats): the build of that day moved this student to a section of the course with space and kept them locked there");
    assert.ok(isProblemId(g.id) && !g.room);
    assert.equal(ackItemWords(g.id), "the students the fire limit moved from 95-703 A to 95-712 A");
    const acked = groupProblems({ dataset, assignments: rows, unplaced: [], fireLimit: fire, acks: new Map([[g.id, { by: "e", at: "t" }]]) });
    assert.equal(openCount(acked, "fire"), 0, "accepted like a section past its max");
    assert.equal(ofKind(groupProblems({ dataset, assignments: rows, unplaced: [] }), "fire").length, 0, "no fire limit, no rows");
  });
});

describe("acknowledgements", () => {
  const ev = (runId, item, ts, actor = "erin@cmu.edu") => ({ action: "acknowledge", runId, ts, actor, meta: { item } });
  test("acksFromEvents keeps the newest per item of the one run only", () => {
    const acks = acksFromEvents(
      [
        ev("r1", "conflict:a|b", "2026-10-29T10:00:00Z", "old@cmu.edu"),
        ev("r1", "conflict:a|b", "2026-10-29T12:00:00Z", "new@cmu.edu"),
        ev("r2", "unplaced:c|d", "2026-10-29T13:00:00Z"),
        { action: "export", runId: "r1", ts: "2026-10-29T14:00:00Z", actor: "x", meta: { item: "unplaced" } },
      ],
      "r1",
    );
    assert.deepEqual([...acks], [["conflict:a|b", { by: "new@cmu.edu", at: "2026-10-29T12:00:00Z" }]]);
    assert.equal(acksFromEvents([ev("r1", "x:y", "t")], null).size, 0);
  });
  test("2026-11-19 (build plan 8.2): a room is accepted on its own id only, and is still counted: never by a section's ack (legacy or new) or the whole 'over capacity' check", () => {
    // two sections of 6 against a max of 5 each in a 10-seat room: each past its own max, and the room past its seats
    const meetings = [{ days: "MW", start: 540, end: 620, room: "HBH A301", roomCapacity: 10 }];
    const shared = {
      students: Array.from({ length: 12 }, (_, i) => ({ andrewId: `q${String(i).padStart(8, "0")}`, program: "MISM" })),
      sections: [
        { course: "94-704", section: "B1", capacity: 5, room: "HBH A301", roomCapacity: 10, meetings },
        { course: "94-804", section: "B1", capacity: 5, room: "HBH A301", roomCapacity: 10, meetings },
      ],
      programs: [],
      exemptions: {},
    };
    const rows = shared.students.map((st, i) => [st.andrewId, i < 6 ? "94-704" : "94-804", i < 6 ? "94-704 B1" : "94-804 B1", false]);
    const ROOM = "over_max:HBH A301 · 94-704 B1 + 94-804 B1 12/10"; // the label with the numbers shown (roomAcceptKey)
    const grouped = (acks) => ofKind(groupProblems({ dataset: shared, assignments: rows, unplaced: [], acks: new Map(acks) }), "over_max");
    const room = (gs) => gs.find((g) => g.room);
    assert.deepEqual(grouped([]).map((g) => g.id).sort(), [ROOM, "over_max:94-704 B1", "over_max:94-804 B1"].sort());
    const newer = { by: "erin@cmu.edu", at: "2026-11-10T15:00:00.000Z" };
    const legacy = { by: "erin@cmu.edu", at: "2026-11-04T23:59:59.000Z" }; // before the room had its own id
    const every = [
      [[ROOM, newer]], // the room's own id: accepted, and still counted
      [["over_max:94-704 B1", legacy]], // a member ack recorded before 2026-11-05: no longer stands for the room
      [["over_max:94-804 B1", newer]],
      [["over_capacity", newer]], // the whole "Section max" check seen on Exports
      [["over_capacity", legacy]],
      [[ROOM, newer], ["over_max:94-704 B1", legacy], ["over_max:94-804 B1", newer], ["over_capacity", legacy]], // all at once
    ];
    for (const acks of every) {
      const gs = grouped(acks);
      const own = acks.find(([id]) => id === ROOM)?.[1];
      // accepted only by the room's own id; a section's ack or the whole-kind one never accepts it
      assert.deepEqual(room(gs).roomAccepted, own, JSON.stringify(acks));
      assert.equal(roomsAccepted(gs).length, own ? 1 : 0, JSON.stringify(acks));
      // accepted or not, the room is never `acknowledged`, so nothing that counts open rows drops it
      assert.equal(room(gs).acknowledged, undefined, JSON.stringify(acks));
      assert.equal(roomGroups(gs).filter((g) => !g.acknowledged).length, 1, "the Dashboard's room figure still counts it");
      assert.ok(openCount(gs, "over_max") >= 1, "the room stays in the open count");
      assert.equal(allAcknowledged(gs, "over_max"), false, "the kind is never all acknowledged while a room is over");
    }
    // the room's label without the numbers, or with other numbers (an accept recorded at 11 / 10), accepts nothing
    for (const old of ["over_max:HBH A301 · 94-704 B1 + 94-804 B1", "over_max:HBH A301 · 94-704 B1 + 94-804 B1 11/10", "over_max:HBH A301 · 94-704 B1 + 94-804 B1 12/9"]) {
      assert.equal(room(grouped([[old, newer]])).roomAccepted, undefined, old);
      assert.equal(roomGroups(grouped([[old, newer]])).length, 1, "still counted");
    }
    // Export's "Room seats" item (over_room, "I've seen this") says the list was seen: it accepts no room
    const seenOnExport = grouped([["over_room", newer]]);
    assert.equal(room(seenOnExport).roomAccepted, undefined);
    assert.equal(room(seenOnExport).acknowledged, undefined);
    assert.equal(roomsAccepted(seenOnExport).length, 0);
    // the Dashboard's own expression ((app)/page.tsx roomsOpenEvents) keeps an accepted room's event
    const acceptedGs = groupProblems({ dataset: shared, assignments: rows, unplaced: [], acks: new Map([[ROOM, newer]]) });
    const events = overMaxFigure(shared.sections, rows).over;
    const roomsOpenEvents = events.filter((e) => e.kind === "room" && roomGroups(acceptedGs).some((g) => !g.acknowledged && g.title === e.key));
    assert.deepEqual(roomsOpenEvents.map((e) => [e.key, e.load, e.capacity]), [["HBH A301 · 94-704 B1 + 94-804 B1", 12, 10]], "the number stays 1");
    assert.equal(roomsAccepted(acceptedGs).length, 1, "and the figure's line says 1 accepted");
    // a section's own "over its max" is still accepted on its own row (the section max may be overridden)
    assert.deepEqual(grouped([["over_max:94-804 B1", newer]]).find((g) => g.id === "over_max:94-804 B1").acknowledged, newer);
    assert.ok(grouped([["over_capacity", newer]]).filter((g) => !g.room).every((g) => g.acknowledged), "the sections, not the room");
    // with every section accepted the room alone is open, so the kind is never "all acknowledged"
    const allSecs = grouped([["over_max:94-704 B1", newer], ["over_max:94-804 B1", newer]]);
    assert.equal(openCount(allSecs, "over_max"), 1);
    assert.equal(allAcknowledged(allSecs, "over_max"), false);
    // the room row carries its fix instead: no other section of either course, so the Rooms page
    assert.deepEqual(room(grouped([])).roomFix, { kind: "one_section", courses: ["94-704", "94-804"] });
    assert.equal(room(grouped([])).fixHref, "/rooms");
  });

  test("the Results heading counts the figure's events, with the check-the-data rows apart (2026-11-06: 54 against 52)", () => {
    const groups = [
      { id: "over_max:95-703 A", kind: "over_max", columns: ["95-703 A", "41 / 40", "+1 over the max"], rows: [], students: [], fixHref: "" },
      { id: "over_max:94-431 B2", kind: "over_max", columns: ["94-431 B2", "3 / 4", CHECK_DATA_WHY], rows: [], students: [], fixHref: "" },
      { id: "conflict:x", kind: "conflict", columns: [], rows: [], students: [], fixHref: "" },
    ];
    assert.deepEqual(overMaxEventGroups(groups).map((g) => g.id), ["over_max:95-703 A"]);
    assert.equal(isCheckDataGroup(groups[1]), true);
    assert.equal(isCheckDataGroup(groups[0]), false);
  });

  test("an acknowledged group lowers openCount; allAcknowledged only when every group is; legacy item covers the kind", () => {
    const assignments = [
      ["s1", "94-879", "94-879 D2", false],
      ["s1", "95-891", "95-891 B", false],
      ["s2", "94-879", "94-879 A", false],
      ["s2", "95-712", "95-712 A", false],
    ];
    const unplaced = [["s3", "93-861", "a"]];
    const none = groupProblems({ dataset, assignments, unplaced });
    assert.equal(openCount(none, "conflict"), 2);
    assert.equal(allAcknowledged(none, "conflict"), false);
    assert.equal(allAcknowledged(none, "over_max"), false);
    const ack = { by: "erin@cmu.edu", at: "2026-10-29T12:00:00Z" };
    const one = groupProblems({ dataset, assignments, unplaced, acks: new Map([["conflict:94-879 D2|95-891 B", ack]]) });
    assert.equal(openCount(one, "conflict"), 1);
    assert.deepEqual(ofKind(one, "conflict").find((g) => g.id === "conflict:94-879 D2|95-891 B").acknowledged, ack);
    assert.equal(allAcknowledged(one, "conflict"), false);
    const all = groupProblems({ dataset, assignments, unplaced, acks: new Map([["conflicts", ack], ["unplaced", ack]]) });
    assert.equal(openCount(all, "conflict"), 0);
    assert.equal(allAcknowledged(all, "conflict"), true);
    assert.equal(allAcknowledged(all, "unplaced"), true);
    assert.equal(openCount(all, "unplaced"), 0);
  });
});
