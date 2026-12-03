// node --test src/lib/room-fix.test.mjs — PR 4a.1 (Parth's rule, 2026-11-10): a room's seats are never overridden; its
// row offers "Move N students to another section with space" (room-fix.ts), and a recomputed reason line (GAP 3,
// reason-now.ts), and Results' Section capacity panel says OVER ROOM from the room events (capacity.ts). Pure: no
// Firebase. Synthetic ids only.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { roomFix, roomFixWords, roomFixActions } = await import("./room-fix.ts");
const { overMaxFigure, sectionGroupLoads } = await import("./over-max.ts");
const { groupProblems, roomGroups, ofKind } = await import("./problems.ts");
const { groupReasonLine, ownClashLine, reasonLine, reasonNow, isSeatReason } = await import("./reason-now.ts");
const { capacityRows, STATUS_LABEL } = await import("./capacity.ts");
const { archiveInputKey } = await import("./archive-naming.ts");

const meet = (days, start, room, roomCapacity) => [{ days, start, end: start + 80, room, roomCapacity }];
const sec = (course, section, extra) => ({ course, section, title: "", units: 6, mini: "F", capacity: 40, maxEnrollment: 40, enrolled: 0, ...extra });
const ids = (n, from = 0) => Array.from({ length: n }, (_, i) => `s${String(i + from).padStart(7, "0")}`);
const roomEvents = (ds, rows) => overMaxFigure(ds.sections, rows, ds.recordsMax).over.filter((e) => e.kind === "room");
/** The room's occupancy after `moves`, at the event's moment, and every room event after them. */
const after = (rows, moves) => rows.map((r) => {
  const m = moves.find((x) => x.andrewId === r[0] && x.course === r[1]);
  return m ? [r[0], r[1], m.to, r[3]] : r;
});

/** 90-777 A1 in HBH 1202 (`seats`), 10 placed + `enrolled`; A2 and A3 in other rooms. */
function world({ seats = 8, a2Seats = 30, a3Seats = 30, a2Enrolled = 0, a3Enrolled = 0, locked = [] } = {}) {
  const ds = {
    recordsMax: true,
    students: [],
    programs: [],
    exemptions: {},
    sections: [
      sec("90-777", "A1", { room: "HBH 1202", roomCapacity: seats, meetings: meet("TR", 780, "HBH 1202", seats) }),
      sec("90-777", "A2", { room: "HBH 1204", roomCapacity: a2Seats, enrolled: a2Enrolled, meetings: meet("TR", 900, "HBH 1204", a2Seats) }),
      sec("90-777", "A3", { room: "HBH 1206", roomCapacity: a3Seats, enrolled: a3Enrolled, meetings: meet("MW", 540, "HBH 1206", a3Seats) }),
      sec("95-703", "A", { room: "HBH 2001", roomCapacity: 60, meetings: meet("MW", 540, "HBH 2001", 60) }), // clashes with A3
    ],
  };
  const rows = ids(10).map((aid, i) => [aid, "90-777", "90-777 A1", locked.includes(i)]);
  return { ds, rows };
}

test("the moves: only unlocked rows, never past a target room's seats, never a Monday-to-Thursday clash; they fix the room", () => {
  // 10 in 8 seats (+2); A2 has 1 free seat in its room, A3 has plenty but meets MW 9:00 like 95-703 A
  const { ds, rows } = world({ a2Seats: 1, locked: [9, 8] });
  // the students in 95-703 A can't go to A3 (a clash): give it to the last unlocked rows, the first ones the fix tries
  const placed = [...rows, ["s0000007", "95-703", "95-703 A", false], ["s0000006", "95-703", "95-703 A", false]];
  const [e] = roomEvents(ds, placed);
  assert.deepEqual([e.load, e.capacity, e.overBy], [10, 8, 2]);
  const fix = roomFix(ds, placed, e);
  assert.equal(fix.kind, "move");
  assert.equal(fix.short, 0);
  assert.equal(fix.moves.length, 2);
  for (const m of fix.moves) {
    assert.ok(!["s0000009", "s0000008"].includes(m.andrewId), "never a locked row");
    assert.ok(!(m.to === "90-777 A3" && ["s0000007", "s0000006"].includes(m.andrewId)), "never into a clash");
  }
  assert.equal(fix.moves.filter((m) => m.to === "90-777 A2").length, 1, "A2's room takes one, its one free seat");
  const moved = after(placed, fix.moves);
  assert.deepEqual(roomEvents(ds, moved), [], "the room is within its seats, and no target room went past its own");
  // the batch Review saves (every save gate re-checks it)
  assert.deepEqual(roomFixActions(fix.moves)[0], { kind: "move", andrewId: fix.moves[0].andrewId, course: "90-777", to: fix.moves[0].to });
  // PR 4b-1 (a default pending Parth's decision 4): each transfer is saved locked, so a rebuild keeps it
  assert.deepEqual(roomFixActions(fix.moves)[1], { kind: "lock", andrewId: fix.moves[0].andrewId, course: "90-777" });
  assert.equal(roomFixActions(fix.moves).length, 2 * fix.moves.length);
  assert.equal(roomFixWords(fix), "Move 2 students to another section with space");
});

test("a target's room already full (by enrollment elsewhere) is never filled past it: what fits moves, the rest needs a larger room", () => {
  const { ds, rows } = world({ seats: 6, a2Seats: 20, a2Enrolled: 19, a3Seats: 20, a3Enrolled: 20 }); // +4; A2 has 1 seat, A3 none
  const [e] = roomEvents(ds, rows);
  const fix = roomFix(ds, rows, e);
  assert.deepEqual([fix.kind, fix.moves.length, fix.short], ["move", 1, 3]);
  assert.deepEqual(fix.moves.map((m) => m.to), ["90-777 A2"]);
  const loads = sectionGroupLoads(ds.sections, after(rows, fix.moves), ds.recordsMax);
  assert.ok(loads.get("90-777 A2").roomEvents.length === 0 && loads.get("90-777 A3").roomEvents.length === 0, "no target room overfilled");
  assert.equal(roomFixWords(fix), "Move 1 student to another section with space (3 more need a larger room)");
});

test("nothing to move: the only section of the course, no section with space, or only locked rows (from the Master sheet)", () => {
  const lone = { recordsMax: true, students: [], programs: [], exemptions: {}, sections: [sec("90-777", "A1", { room: "HBH 1202", roomCapacity: 45, enrolled: 44, meetings: meet("TR", 780, "HBH 1202", 45) })] };
  const loneRows = ids(6).map((aid) => [aid, "90-777", "90-777 A1", false]);
  const [e1] = roomEvents(lone, loneRows);
  assert.deepEqual(roomFix(lone, loneRows, e1), { kind: "one_section", courses: ["90-777"] });
  assert.equal(roomFixWords(roomFix(lone, loneRows, e1)), "90-777 has no other section: move the class to a larger room (Rooms page)");
  const full = world({ a2Seats: 0 + 5, a2Enrolled: 5, a3Seats: 3, a3Enrolled: 3 });
  const [e2] = roomEvents(full.ds, full.rows);
  assert.deepEqual(roomFix(full.ds, full.rows, e2), { kind: "no_space", courses: ["90-777"], alone: [] });
  assert.equal(roomFixWords(roomFix(full.ds, full.rows, e2)), "No other section of 90-777 has space: move the class to a larger room (Rooms page)");
  // 9 locked rows in 8 seats: no unlocked move can fix it. PR 4a.1 review: "From the Master sheet" only when they are
  // the Master sheet's locks (the run records Master locks and the version no other origin for them); else "locked"
  const locked = world({ locked: [0, 1, 2, 3, 4, 5, 6, 7, 8] });
  const [e3] = roomEvents(locked.ds, locked.rows);
  assert.deepEqual(roomFix(locked.ds, locked.rows, e3), { kind: "locked", by: "locks" }, "no lock origin known: never 'from the Master sheet'");
  assert.deepEqual(roomFix(locked.ds, locked.rows, e3, { masterLocked: true }), { kind: "locked", by: "master" });
  assert.deepEqual(roomFix(locked.ds, locked.rows, e3, { masterLocked: true, origins: { "s0000003|90-777": "hand" } }), { kind: "locked", by: "locks" }, "one of them locked by hand");
  assert.equal(roomFixWords({ kind: "locked", by: "master" }), "From the Master sheet: move the class to a larger room or release a lock");
  assert.equal(roomFixWords({ kind: "locked", by: "locks" }), "Locked placements fill the room past its seats: move the class to a larger room or release a lock");
  // students already enrolled are more than the seats on their own: no lock to release
  const enrolled = world({ seats: 8 });
  enrolled.ds.sections[0].enrolled = 9;
  const [e4] = roomEvents(enrolled.ds, enrolled.rows);
  assert.deepEqual(roomFix(enrolled.ds, enrolled.rows, e4, { masterLocked: true }), { kind: "locked", by: "enrolled" });
  assert.equal(roomFixWords({ kind: "locked", by: "enrolled" }), "The students already enrolled fill the room past its seats: move the class to a larger room (Rooms page)");
  // the problem table's room row: no override, its fix (the Rooms page when there is nothing to move)
  const [g] = roomGroups(groupProblems({ dataset: lone, assignments: loneRows, unplaced: [] }));
  assert.deepEqual([g.roomFix.kind, g.fixHref, g.acknowledged], ["one_section", "/rooms", undefined]);
  const [g2] = roomGroups(groupProblems({ dataset: world().ds, assignments: world().rows, unplaced: [] }));
  assert.equal(g2.fixHref, "/review#fix-room/HBH%201202%20%C2%B7%2090-777%20A1");
});

test("GAP 3: the reason shown is worked out again on the seats on screen; the stored text stays the id; '(at build, Run #N)' when it can't be", () => {
  // the build said A1 was full at 50 / 50; the Rooms page lowered HBH 1202 to 45 and the max is 40
  const ds = {
    recordsMax: true,
    students: [{ andrewId: "x1", program: "MISM" }],
    programs: [],
    exemptions: {},
    sections: [
      sec("90-777", "A1", { room: "HBH 1202", roomCapacity: 45, enrolled: 50, meetings: meet("TR", 780, "HBH 1202", 45) }),
      sec("90-777", "A2", { room: "HBH 1204", roomCapacity: 30, meetings: meet("MW", 540, "HBH 1204", 30) }),
      sec("95-703", "A", { room: "HBH 2001", roomCapacity: 60, meetings: meet("MW", 540, "HBH 2001", 60) }),
    ],
  };
  const assignments = [["x1", "95-703", "95-703 A", false]];
  const stored = "no seat: every section of 90-777 is full — A1 full (50 / 50 in HBH 1202 (50 seats)); A2 full (30 / 30)";
  assert.ok(isSeatReason(stored));
  const row = ["x1", "90-777", stored];
  assert.equal(reasonNow(ds, assignments, "90-777", "x1"), "A1 full now: 50 / 40 (HBH 1202 has 45 seats); A2 clashes with 95-703 A");
  assert.equal(reasonLine(ds, assignments, row, 3), "A1 full now: 50 / 40 (HBH 1202 has 45 seats); A2 clashes with 95-703 A");
  assert.equal(reasonNow(ds, [], "90-777"), "A1 full now: 50 / 40 (HBH 1202 has 45 seats); A2 has 30 seats free now");
  // the course gone from this dataset, or no dataset: the stored text, marked as the build's
  assert.equal(reasonLine(ds, assignments, ["x1", "90-999", "no seat: every section of 90-999 is full — A full (3 / 3)"], 3), "no seat: every section of 90-999 is full — A full (3 / 3) (at build, Run #3)");
  assert.equal(reasonLine(null, assignments, row, 3), `${stored} (at build, Run #3)`);
  // a reason that isn't about seats is shown as it is; so is the fire limit's (EGM review, 2026-11-11: it names the room
  // and the moment the build kept at its seats, which the sections' seats on screen don't say)
  const fire = "no seat: HBH A301 is full on F 11:00AM-12:20PM in Mini 1 (150 seats); the room can't be overfilled";
  assert.ok(!isSeatReason(fire));
  assert.equal(groupReasonLine(ds, assignments, "90-777", fire, 3), fire);
  for (const other of ["choice needed: pick one of 90-777 or 90-778", "no sections offered this term", "added from Ask", fire]) {
    assert.equal(reasonLine(ds, assignments, ["x1", "90-777", other], 3), other);
  }
  // the Needs attention table: the recomputed Why (the course's: PR 4a.1 review, MAJOR 3), the stored id; the student's
  // own clash on the student's row
  const [g] = ofKind(groupProblems({ dataset: ds, assignments, unplaced: [row], runNumber: 3 }), "unplaced");
  assert.equal(g.id, `unplaced:90-777|${stored}`);
  assert.equal(g.columns[1], "A1 full now: 50 / 40 (HBH 1202 has 45 seats); A2 has 30 seats free now");
  assert.equal(g.rows[0].note, "A2 clashes with 95-703 A");
});

test("PR 4a.1 review (MAJOR 3): one student's own clash is never a whole group's Why; it goes on that student's row", () => {
  // two students unplaced in 90-777 for the same stored reason (one group). Only x1 takes 95-703 A, which clashes with
  // A2 (MW 9:00); x2's week is clear. x1 is first, so the group's Why used to be x1's own week for both.
  const ds = {
    recordsMax: true,
    students: [{ andrewId: "x1", program: "MISM" }, { andrewId: "x2", program: "MISM" }],
    programs: [],
    exemptions: {},
    sections: [
      sec("90-777", "A1", { room: "HBH 1202", roomCapacity: 45, enrolled: 50, meetings: meet("TR", 780, "HBH 1202", 45) }),
      sec("90-777", "A2", { room: "HBH 1204", roomCapacity: 30, meetings: meet("MW", 540, "HBH 1204", 30) }),
      sec("95-703", "A", { room: "HBH 2001", roomCapacity: 60, meetings: meet("MW", 540, "HBH 2001", 60) }),
    ],
  };
  const assignments = [["x1", "95-703", "95-703 A", false]];
  const stored = "no seat: every section of 90-777 is full — A1 full (50 / 50 in HBH 1202 (50 seats)); A2 full (30 / 30)";
  const fixes = [{ kind: "none", text: "" }, { kind: "move", text: "Move to 90-777 A2", move: { andrewId: "x2", course: "90-777", to: "90-777 A2" } }];
  const groups = ofKind(groupProblems({ dataset: ds, assignments, unplaced: [["x1", "90-777", stored], ["x2", "90-777", stored]], suggestFix: fixes, runNumber: 3 }), "unplaced");
  assert.equal(groups.length, 1, "one group: same course, same stored reason");
  const [g] = groups;
  assert.equal(g.columns[1], "A1 full now: 50 / 40 (HBH 1202 has 45 seats); A2 has 30 seats free now", "the course's line, no student's clash");
  assert.doesNotMatch(g.columns[1], /clash|95-703/);
  assert.deepEqual(g.rows.map((r) => [r.andrewId, r.note]), [["x1", "A2 clashes with 95-703 A"], ["x2", "Move to 90-777 A2"]], "each student's own");
  // the helpers on their own: the group's line, and each student's own clash (none for x2)
  assert.equal(groupReasonLine(ds, assignments, "90-777", stored, 3), g.columns[1]);
  assert.equal(ownClashLine(ds, assignments, "90-777", "x1"), "A2 clashes with 95-703 A");
  assert.equal(ownClashLine(ds, assignments, "90-777", "x2"), null);
  // a full section is never a student's clash (it has no seat to take): x1's 95-704 B meets with A1, which is full
  const more = { ...ds, sections: [...ds.sections, sec("95-704", "B", { room: "HBH 2002", roomCapacity: 60, meetings: meet("TR", 780, "HBH 2002", 60) })] };
  assert.equal(ownClashLine(more, [...assignments, ["x1", "95-704", "95-704 B", false]], "90-777", "x1"), "A2 clashes with 95-703 A");
  // one student's own line (Review, Results' peek) keeps both
  assert.equal(reasonLine(ds, assignments, ["x1", "90-777", stored], 3), "A1 full now: 50 / 40 (HBH 1202 has 45 seats); A2 clashes with 95-703 A");
  // a reason that isn't about seats: the stored text for the group, no clash note
  const [c] = ofKind(groupProblems({ dataset: ds, assignments, unplaced: [["x1", "90-777", "choice needed: pick one"]] }), "unplaced");
  assert.deepEqual([c.columns[1], c.rows[0].note], ["choice needed: pick one", undefined]);
});

test("GAP 2 (TypeScript): OVER ROOM from the report's room events, first; two pooled sections within the room's seats but past the sum of their maxes are not", () => {
  const row = (key, extra) => ({ key, course: key.split(" ")[0], title: "", section: key.split(" ")[1], times: "TR 1:00 PM", totalLoad: 50, existingEnrolled: 44, assigned: 6, capacity: 40, ...extra });
  const rows = capacityRows(
    [
      // a lone section in a lowered room: own max 40 is the more-over side, but the room event makes it OVER ROOM
      row("90-777 A1", { roomEvent: "HBH 1202 · 90-777 A1", capacityNote: "OVER ROOM: 50 / 45 in HBH 1202 (+5); also over the max 50 / 40 (+10)." }),
      // two cross-listed sections of 7 against maxes of 5 in a 20-seat room: over their own maxes, never OVER ROOM
      row("94-704 A", { totalLoad: 7, existingEnrolled: 0, assigned: 7, capacity: 5, groupLoad: 14, sharedWith: "94-804 A", sharedMax: 20, checkData: false, roomEvent: "" }),
      row("94-804 A", { totalLoad: 7, existingEnrolled: 0, assigned: 7, capacity: 5, groupLoad: 14, sharedWith: "94-704 A", sharedMax: 20, checkData: false, roomEvent: "" }),
      row("95-703 A", { totalLoad: 10, existingEnrolled: 0, assigned: 10, capacity: 20 }),
    ],
    new Map(),
  );
  assert.deepEqual(rows.map((r) => [r.key, r.status]), [["90-777 A1", "over_room"], ["94-704 A", "over"], ["94-804 A", "over"], ["95-703 A", "ok"]]);
  assert.equal(STATUS_LABEL.over_room, "Over room");
});

test("the filed copy's identity carries the seats it was made with (a lowered room is filed anew)", () => {
  const base = { datasetId: "ds1", dataset: {}, assignments: [], unplaced: [], settings: {}, programs: [], file: "schedule.xlsx", program: "All programs", runStatus: "draft", practice: false, termName: "Fall 2027", versionId: "v1" };
  assert.equal(archiveInputKey(base), archiveInputKey({ ...base, seatsKey: "" }), "no lowered room: the key from before");
  assert.notEqual(archiveInputKey(base), archiveInputKey({ ...base, seatsKey: "HBH1202=45" }));
  assert.notEqual(archiveInputKey({ ...base, seatsKey: "HBH1202=45" }), archiveInputKey({ ...base, seatsKey: "HBH1202=40" }));
});

// ---------- PR 4a.1 review (minor 7): the moves in the cases the first tests did not reach ----------
/** A room event's moves applied, and every room event left after them. */
const fixed = (ds, rows, fix) => roomEvents(ds, after(rows, fix.moves));
const lone = (n, course, key, from = 0) => ids(n, from).map((aid) => [aid, course, key, false]);
const ds0 = (sections) => ({ recordsMax: true, students: [], programs: [], exemptions: {}, sections });

test("a target room shared at that time by another class: its free seats are the room's, both classes counted", () => {
  // 90-777 A2 meets in HBH 1204 (10 seats) at TR 3:00 with 90-999 X (9 enrolled) there too: 1 seat, not 10
  const ds = ds0([
    sec("90-777", "A1", { room: "HBH 1202", roomCapacity: 8, meetings: meet("TR", 780, "HBH 1202", 8) }),
    sec("90-777", "A2", { room: "HBH 1204", roomCapacity: 10, meetings: meet("TR", 900, "HBH 1204", 10) }),
    sec("90-999", "X", { room: "HBH 1204", roomCapacity: 10, enrolled: 9, meetings: meet("TR", 900, "HBH 1204", 10) }),
  ]);
  const rows = lone(10, "90-777", "90-777 A1");
  const [e] = roomEvents(ds, rows);
  const fix = roomFix(ds, rows, e);
  assert.deepEqual([fix.kind, fix.moves.map((m) => m.to), fix.short], ["move", ["90-777 A2"], 1]);
  assert.deepEqual(fixed(ds, rows, fix).map((x) => [x.room, x.load, x.capacity]), [["HBH 1202", 9, 8]], "HBH 1204 holds 10 in 10; only A1's room is left, by 1");
  assert.equal(roomFixWords(fix), "Move 1 student to another section with space (1 more need a larger room)");
});

test("a Friday-only meeting: an overlap on Friday is no clash, but the room's Friday seats still hold", () => {
  // A2 meets only on Friday 9:00 in HBH 1204 (30 seats) with 90-555 Z (29 enrolled) there then: 1 seat; the student
  // tried first (the newest placement) also takes 95-801 F on Friday 9:00, which Parth's rule allows
  const ds = ds0([
    sec("90-777", "A1", { room: "HBH 1202", roomCapacity: 8, meetings: meet("TR", 780, "HBH 1202", 8) }),
    sec("90-777", "A2", { room: "HBH 1204", roomCapacity: 30, meetings: meet("F", 540, "HBH 1204", 30) }),
    sec("90-555", "Z", { room: "HBH 1204", roomCapacity: 30, enrolled: 29, meetings: meet("F", 540, "HBH 1204", 30) }),
    sec("95-801", "F", { room: "HBH 3000", roomCapacity: 60, meetings: meet("F", 540, "HBH 3000", 60) }),
  ]);
  const rows = [...lone(10, "90-777", "90-777 A1"), ["s0000009", "95-801", "95-801 F", false]];
  const [e] = roomEvents(ds, rows);
  const fix = roomFix(ds, rows, e);
  assert.deepEqual(fix.moves, [{ andrewId: "s0000009", course: "90-777", from: "90-777 A1", to: "90-777 A2" }], "a Friday overlap is no clash");
  assert.equal(fix.short, 1, "the Friday moment has one seat");
  assert.deepEqual(fixed(ds, rows, fix).map((x) => x.room), ["HBH 1202"], "HBH 1204's Friday moment is within its seats");
});

test("Mini 1 and Mini 2: another mini is no clash and shares no room moment; the same mini at the same time is a clash", () => {
  // A2 is a Mini 1 section at TR 9:00 in HBH 1204 (2 seats); 90-556 Y, Mini 2, fills HBH 1204 at the same time
  const sections = (otherMini) => ds0([
    sec("90-777", "A1", { room: "HBH 1202", roomCapacity: 8, meetings: meet("TR", 780, "HBH 1202", 8) }),
    sec("90-777", "A2", { mini: "1", room: "HBH 1204", roomCapacity: 2, meetings: meet("TR", 540, "HBH 1204", 2) }),
    sec("90-556", "Y", { mini: "2", room: "HBH 1204", roomCapacity: 2, enrolled: 2, meetings: meet("TR", 540, "HBH 1204", 2) }),
    sec("95-802", "B", { mini: otherMini, room: "HBH 3000", roomCapacity: 60, meetings: meet("TR", 540, "HBH 3000", 60) }),
  ]);
  const rows = [...lone(10, "90-777", "90-777 A1"), ["s0000009", "95-802", "95-802 B", false]];
  const mini2 = sections("2");
  const [e] = roomEvents(mini2, rows);
  const fix = roomFix(mini2, rows, e);
  assert.deepEqual(fix.moves.map((m) => [m.andrewId, m.to]), [["s0000009", "90-777 A2"], ["s0000008", "90-777 A2"]], "Y's Mini 2 neither clashes nor takes A2's Mini 1 seats");
  assert.deepEqual(fixed(mini2, rows, fix), []);
  // the student's other class in Mini 1 at that time: a clash, so A2 goes to the next students
  const mini1 = sections("1");
  const other = roomFix(mini1, rows, roomEvents(mini1, rows)[0]);
  assert.deepEqual(other.moves.map((m) => m.andrewId), ["s0000008", "s0000007"], "never the student with a Mini 1 clash");
});

test("a room event with two courses: only the course with another section moves; the words name the one with none", () => {
  // 90-777 A1 and 90-888 A1 share HBH 1202 (8 seats) at TR 1:00: 10 / 8. 90-888 has no other section.
  const world2 = (a2Seats, a2Enrolled = 0) => ds0([
    sec("90-777", "A1", { room: "HBH 1202", roomCapacity: 8, meetings: meet("TR", 780, "HBH 1202", 8) }),
    sec("90-888", "A1", { room: "HBH 1202", roomCapacity: 8, meetings: meet("TR", 780, "HBH 1202", 8) }),
    sec("90-777", "A2", { room: "HBH 1204", roomCapacity: a2Seats, enrolled: a2Enrolled, meetings: meet("TR", 900, "HBH 1204", a2Seats) }),
  ]);
  const rows = [...lone(5, "90-777", "90-777 A1"), ...lone(5, "90-888", "90-888 A1", 5)];
  const ds = world2(30);
  const [e] = roomEvents(ds, rows);
  assert.deepEqual([e.members, e.overBy], [["90-777 A1", "90-888 A1"], 2]);
  const fix = roomFix(ds, rows, e);
  assert.deepEqual(fix.moves.map((m) => [m.course, m.to]), [["90-777", "90-777 A2"], ["90-777", "90-777 A2"]], "never a 90-888 student");
  assert.deepEqual(fixed(ds, rows, fix), []);
  // A2 full: nothing moves, and the row says which course has no other section and which has no space
  const full = world2(5, 5);
  const none = roomFix(full, rows, roomEvents(full, rows)[0]);
  assert.deepEqual(none, { kind: "no_space", courses: ["90-777"], alone: ["90-888"] });
  assert.equal(roomFixWords(none), "90-888 has no other section; no other section of 90-777 has space: move the class to a larger room (Rooms page)");
  // neither course has another section
  assert.equal(roomFixWords({ kind: "one_section", courses: ["90-777", "90-888"] }), "90-777, 90-888 have no other section: move the class to a larger room (Rooms page)");
});

test("the only section with space clashes Monday to Thursday for every student who could move: the row says so", () => {
  const ds = ds0([
    sec("90-777", "A1", { room: "HBH 1202", roomCapacity: 8, meetings: meet("TR", 780, "HBH 1202", 8) }),
    sec("90-777", "A2", { room: "HBH 1204", roomCapacity: 30, meetings: meet("MW", 540, "HBH 1204", 30) }),
    sec("95-703", "A", { room: "HBH 2001", roomCapacity: 60, meetings: meet("MW", 540, "HBH 2001", 60) }),
  ]);
  const rows = [...lone(10, "90-777", "90-777 A1"), ...ids(10).map((aid) => [aid, "95-703", "95-703 A", false])];
  const fix = roomFix(ds, rows, roomEvents(ds, rows)[0]);
  assert.deepEqual(fix, { kind: "clash", courses: ["90-777"], alone: [] });
  assert.equal(roomFixWords(fix), "The other sections of 90-777 with space clash Monday to Thursday with these students' other classes: move the class to a larger room (Rooms page)");
});

test("two rooms past their seats offered the same free seat: each is worked out apart, and again after the other is saved", () => {
  // A1 (HBH 1202, TR 1:00) and A3 (HBH 1206, MW 1:00) are each 9 in 8 seats; A2's room (HBH 1204) has 1 free seat
  const ds = ds0([
    sec("90-777", "A1", { room: "HBH 1202", roomCapacity: 8, meetings: meet("TR", 780, "HBH 1202", 8) }),
    sec("90-777", "A2", { room: "HBH 1204", roomCapacity: 10, enrolled: 9, meetings: meet("TR", 900, "HBH 1204", 10) }),
    sec("90-777", "A3", { room: "HBH 1206", roomCapacity: 8, meetings: meet("MW", 780, "HBH 1206", 8) }),
  ]);
  const rows = [...lone(9, "90-777", "90-777 A1"), ...lone(9, "90-777", "90-777 A3", 9)];
  const [e1, e3] = roomEvents(ds, rows);
  assert.deepEqual([e1.room, e3.room], ["HBH 1202", "HBH 1206"]);
  const f1 = roomFix(ds, rows, e1);
  const f3 = roomFix(ds, rows, e3);
  assert.deepEqual([f1.moves.map((m) => m.to), f3.moves.map((m) => m.to)], [["90-777 A2"], ["90-777 A2"]], "both see the one free seat");
  // both saved as worked out together would fill HBH 1204 past its seats (the save gate refuses the second: over_room)
  assert.deepEqual(roomEvents(ds, after(after(rows, f1.moves), f3.moves)).map((x) => x.room), ["HBH 1204"]);
  // Review saves one, then the page works the other out again on the new version: no space now, nothing overfilled
  const saved = after(rows, f1.moves);
  const again = roomFix(ds, saved, roomEvents(ds, saved).find((x) => x.room === "HBH 1206"));
  assert.deepEqual(again, { kind: "no_space", courses: ["90-777"], alone: [] });
  assert.deepEqual(roomEvents(ds, saved).map((x) => x.room), ["HBH 1206"]);
});

test("a section with no meeting (TBA) is a target: no room and no time limit it, only its own max (Parth's earlier rule)", () => {
  const ds = (max) => ds0([
    sec("90-777", "A1", { room: "HBH 1202", roomCapacity: 8, meetings: meet("TR", 780, "HBH 1202", 8) }),
    sec("90-777", "A9", { room: "", capacity: max ?? 0, maxEnrollment: max, enrolled: 1, meetings: [] }),
  ]);
  const rows = lone(12, "90-777", "90-777 A1"); // 12 in 8 seats: +4
  const capped = ds(3);
  const fix = roomFix(capped, rows, roomEvents(capped, rows)[0]);
  assert.deepEqual([fix.kind, fix.moves.map((m) => m.to), fix.short], ["move", ["90-777 A9", "90-777 A9"], 2], "up to its max of 3 (1 enrolled + 2)");
  // no max on file either: nothing limits it, so it takes every student the room needs to lose
  const open = ds(undefined);
  const all = roomFix(open, rows, roomEvents(open, rows)[0]);
  assert.deepEqual([all.moves.length, all.short], [4, 0]);
  assert.deepEqual(fixed(open, rows, all), []);
});

// 2026-11-20 (the build plan's section 7): a Z section is never a place to move a student to, and never named free
test("a Z section is never a room-fix target or named as free now; its seats still count in a shared room", () => {
  // A1 is 10 in 8 seats; the only other section is Z1 in a 30-seat room: no move is offered
  const { ds, rows } = world();
  const zds = { ...ds, sections: [ds.sections[0], { ...ds.sections[1], section: "Z1" }, ds.sections[3]] };
  const [e] = roomEvents(zds, rows);
  assert.equal(roomFix(zds, rows, e).kind, "one_section");
  // with A2 back beside Z1, the move goes to A2 only
  const both = { ...ds, sections: [ds.sections[0], ds.sections[1], { ...ds.sections[2], section: "Z1", meetings: meet("F", 540, "HBH 1206", 30) }, ds.sections[3]] };
  const fix = roomFix(both, rows, roomEvents(both, rows)[0]);
  assert.equal(fix.kind, "move");
  assert.deepEqual([...new Set(fix.moves.map((m) => m.to))], ["90-777 A2"]);
  // the live reason never says a Z section has seats free; a course with only Z sections keeps its stored reason
  assert.equal(reasonNow(both, [], "90-777"), "A1 has 8 seats free now; A2 has 30 seats free now");
  const onlyZ = { ...ds, sections: [{ ...ds.sections[1], course: "95-898", section: "Z1" }] };
  assert.equal(reasonNow(onlyZ, [], "95-898"), null);
  assert.equal(ownClashLine(onlyZ, [], "95-898", "s0000000"), null);
});

// review (2026-11-20): with the run's TBA answer "no", a section with no set time is never shown as free now either,
// and the stored reason's own note of what the build did not use stays after the recomputed line
test("the TBA answer no: a class with no set time is never named free now; the stored left-out note stays", () => {
  const ds = {
    sections: [
      { course: "93-861", section: "A", title: "T", units: 12, mini: "F", meetings: [{ days: "MW", start: 570, end: 650 }], capacity: 1, enrolled: 0, maxEnrollment: 1 },
      { course: "93-861", section: "B", title: "T", units: 12, mini: "F", meetings: [], capacity: 10, enrolled: 0, maxEnrollment: 10 },
    ],
    students: [{ andrewId: "x1", program: "P" }, { andrewId: "x2", program: "P" }],
  };
  const rows = [["x1", "93-861", "93-861 A", false]];
  const stored = "no seat for this student in 93-861 — A full (1 / 1) (not used by this build: B has no set time)";
  // yes (and a run that recorded no answer): B is an ordinary class, as before
  assert.match(groupReasonLine(ds, rows, "93-861", stored, 3), /B has 10 seats free now/);
  assert.equal(groupReasonLine(ds, rows, "93-861", stored, 3, undefined, false), "A full now: 1 / 1 (not used by this build: B has no set time)");
  assert.equal(reasonLine(ds, rows, ["x2", "93-861", stored], 3, undefined, false), "A full now: 1 / 1 (not used by this build: B has no set time)");
  const [g] = ofKind(groupProblems({ dataset: ds, assignments: rows, unplaced: [["x2", "93-861", stored]], runNumber: 3, placeTba: false }), "unplaced");
  assert.equal(g.columns[1], "A full now: 1 / 1 (not used by this build: B has no set time)");
  assert.equal(ownClashLine(ds, [], "93-861", "x2", undefined, false), null);
});
