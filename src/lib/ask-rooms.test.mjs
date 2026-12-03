// node --test src/lib/ask-rooms.test.mjs — Ask's room edits (ask-rooms.ts, 2026-11-05): the typed forms a sentence about
// a room is read as, the plan a write becomes (the row Apply saves, the seats before and after, the section limits the
// next build works out, the words), and the read answers, all pure against the fixture's files with rooms. The route
// and the build are in ask-rooms-route.test.mjs. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const R = await import("./ask-rooms.ts");
const P = await import("./ask-plan.ts");
const A = await import("./ask-auto.ts");
const { ROOM_SEATS_ERROR, READ_ONLY_ROOMS } = await import("./rooms.ts");
const fx = await import("./advisor-fixture.mjs");

/** The fixture's files with 95-703's sections in HBH 1006 (sheet 38, max 50), 95-891 A in HBH 2010 (typed room
 *  Capacity 20, max 10) and a room sheet that also lists HBH 1004 (60, nobody in it); 93-801 A has no room. */
function dataset() {
  const d = fx.dataset();
  d.sections = d.sections.map((s) =>
    s.course === "95-703"
      ? { ...s, room: s.section === "B" ? "hbh-1006" : "HBH 1006", roomCapacity: 38, maxEnrollment: 50, capacity: 38 }
      : s.course === "95-891"
        ? { ...s, room: "HBH 2010", roomCapacity: 20, maxEnrollment: 10, capacity: 10 }
        : s,
  );
  d.recordsMax = true;
  d.rooms = [
    { room: "HBH 1006", seats: 38 },
    { room: "HBH 1004", seats: 60 },
  ];
  return d;
}
const cap = (room, seats) => ({ key: room.toUpperCase().replace(/[^A-Z0-9]/g, ""), room, seats, updatedBy: "erin@school.edu", updatedAt: "2026-11-05T12:00:00.000Z" });
const world = (caps = [], extra = {}) => {
  const ds = dataset();
  return { ds, caps, enrolled: R.seatsTakenOf(ds, fx.assignments()), ...extra };
};
const parse = (q) => R.parseRoomCommand(q);

// ---------- the typed forms ----------

test("a room's seats are set in many words; the room is spelled as the files spell it", () => {
  for (const q of [
    "set HBH 1002 to 40 seats",
    "Set hbh-1002 to 40",
    "set HBH 1002's capacity to 40",
    "set HBH 1002’s capacity to 40",
    "change HBH 1002 to 40 seats",
    "set the capacity of HBH 1002 to 40",
    "make HBH 1002 40 seats",
    "update HBH 1002 to 40 seats",
    "set room HBH 1002 to 40 seats",
    "give HBH 1002 40 seats",
    "HBH 1002 has 40 seats now",
    "HBH 1002 seats 40",
    "HBH 1002: 40 seats",
    "HBH 1002 = 40",
    "the capacity of HBH 1002 is 40",
    "please set HBH 1002 to 40 seats, thanks",
    "Can you please set HBH 1002 to 40 seats?",
    "set hbh1002 to 40",
    "change the max for HBH 1002 to 40",
    "set HBH 1002 to 40 seats from now on",
  ]) {
    assert.deepEqual(parse(q), { kind: "room_set", room: "HBH 1002", seats: 40 }, q);
  }
  assert.deepEqual(parse("set HBH A301 to 25 seats"), { kind: "room_set", room: "HBH A301", seats: 25 });
  assert.deepEqual(parse("set GHC 4215 to 120 seats"), { kind: "room_set", room: "GHC 4215", seats: 120 });
  assert.deepEqual(parse("set DH 2210A to 30 seats"), { kind: "room_set", room: "DH 2210A", seats: 30 });
  assert.deepEqual(parse("bump HBH 1002 up to 45 seats"), { kind: "room_set", room: "HBH 1002", seats: 45 });
  // the number is read whole: a room's number is never split into a room and a count
  assert.equal(parse("set HBH 2008"), null);
});

test("a room is added, removed, or put back to the files' number", () => {
  for (const q of ["add room HBH 2008 with 35 seats", "add a room HBH 2008, 35 seats", "add HBH 2008 (35 seats)", "add room HBH 2008 35 seats", "new room HBH 2008 with 35 seats", "add a new room called HBH 2008 with 35 seats", "add HBH 2008 with 35 seats to the room list"]) {
    assert.deepEqual(parse(q), { kind: "room_add", room: "HBH 2008", seats: 35 }, q);
  }
  // no seats: still a room form (the plan asks for the number); "add HBH 2008" alone is nothing
  assert.deepEqual(parse("add room HBH 2008"), { kind: "room_add", room: "HBH 2008", seats: null });
  assert.equal(parse("add HBH 2008"), null);
  for (const q of ["remove room HBH 1002", "delete HBH 1002", "remove HBH 1002 from the rooms", "remove room HBH 1002 from the room list", "get rid of HBH 1002", "remove HBH 1002 as a room"]) {
    assert.deepEqual(parse(q), { kind: "room_remove", room: "HBH 1002" }, q);
  }
  for (const q of ["clear HBH 1002's capacity", "clear the capacity of HBH 1002", "use the room sheet's number for HBH 1002", "reset HBH 1002 to the sheet", "put HBH 1002 back to the sheet's number", "clear the saved capacity for HBH 1002", "use the sheet's seats for hbh 1002", "remove the cap on HBH 1002", "clear HBH 1002"]) {
    assert.deepEqual(parse(q), { kind: "room_clear", room: "HBH 1002" }, q);
  }
});

test("the reads: the room list and one room's seats", () => {
  for (const q of ["what rooms do we have", "what rooms do we have?", "list the rooms", "rooms", "show me the rooms", "which rooms are there", "how many rooms do we have", "list rooms and their seats", "room list", "What rooms does this term use?"]) {
    assert.deepEqual(parse(q), { kind: "room_list" }, q);
  }
  for (const q of ["how many seats does HBH 1002 have", "how many seats does HBH 1002 have?", "how many seats in HBH 1002", "how many seats are in HBH 1002", "what is the capacity of HBH 1002", "capacity of HBH 1002", "how big is HBH 1002", "HBH 1002 capacity?", "what's in HBH 1002", "which sections meet in HBH 1002", "who uses HBH 1002", "tell me about HBH 1002", "what sections are in HBH 1002?"]) {
    assert.deepEqual(parse(q), { kind: "room_seats", room: "HBH 1002" }, q);
  }
});

test("a sentence about a student, a course or a section is never a room form, and the room forms are never a student form", () => {
  const students = fx.dataset().students;
  for (const q of [
    "move x00000003 95-703 to C",
    "move test0004 to 95-703 B",
    "drop 93-861 for x00000003",
    "add 93-861 back for x00000003",
    "remove test0004",
    "set x00000003 to 40",
    "who is in 95-703 A",
    "sections 95-703",
    "how many seats does 95-703 A have",
    "how many seats are left in 95-703 A",
    "put x00000003 in 95-703 A even if it's full",
    "fix the conflicts for test0004",
    "summary",
    "add x00000003 to 95-703 A",
    "remove x00000003 from 95-703 A",
    "set to 40 seats",
    "to 40 seats",
    "undo",
    "lock x00000003 in 95-703 B",
    "delete 95-703 A",
    "is HBH 1002 full",
    "",
  ]) {
    assert.equal(parse(q), null, q);
  }
  for (const q of ["set HBH 1002 to 40 seats", "add room HBH 2008 with 35 seats", "remove room HBH 1002", "clear HBH 1002's capacity", "how many seats does HBH 1002 have"]) {
    assert.equal(A.parseChangeCommand(q), null, q);
    assert.equal(P.parseGroupCommand(q, ["BIDA", "MAM"]), null, q);
    assert.equal(P.parseIdListCommand(q, students), null, q);
  }
  // the no-model hint lists the room forms, and each is read once filled in (ask-plan.test pins the student forms)
  assert.ok(P.NO_MODEL_HINT.includes(" · set <room> to <seats> seats · add room <room> with <seats> seats · remove room <room>."), P.NO_MODEL_HINT);
  assert.ok(P.NO_MODEL_QUESTIONS_HINT.includes(" · what rooms do we have · how many seats does <room> have · "), P.NO_MODEL_QUESTIONS_HINT);
  assert.ok(P.NO_MODEL_QUESTIONS_HINT_ONE_TERM.includes(" · what rooms do we have · how many seats does <room> have."), P.NO_MODEL_QUESTIONS_HINT_ONE_TERM);
  // "set" and "rooms" are words Ask knows (recognizesNothing never calls a room sentence nonsense)
  for (const q of ["set hbh 1002 to forty", "rooms please"]) assert.equal(P.recognizesNothing(q, students, ["BIDA"]), false, q);
});

// ---------- the plan ----------

test("set: a room from the files gets a saved capacity; the row carries the seats before and after and the limits that move", () => {
  const r = R.roomPlanOf({ kind: "room_set", room: "HBH 1006", seats: 40 }, world(), true);
  assert.ok("plan" in r, JSON.stringify(r));
  const { plan } = r;
  assert.equal(plan.kind, "set");
  assert.equal(plan.canApply, true);
  assert.deepEqual(plan.rows.map((x) => [x.key, x.room, x.before, x.after, x.action, x.expect, x.red, x.isNew]), [["HBH1006", "HBH 1006", 38, 40, 40, null, false, false]]);
  // the smaller of the max (50) and the room: 38 → 40, for every section in the room (both spellings of it)
  assert.deepEqual(
    plan.rows[0].sections.map((s) => [s.key, s.limitBefore, s.limitAfter, s.enrolled]),
    [
      ["95-703 A", 38, 40, 3],
      ["95-703 B", 38, 40, 3],
      ["95-703 C", 38, 40, 0],
    ],
  );
  assert.equal(
    plan.intro,
    "HBH 1006: 38 seats → 40 seats (the files say 38; a saved capacity wins, for every term of this workspace). Section limits: 95-703 A 38 → 40, 95-703 B 38 → 40, 95-703 C 38 → 40. Nothing changes until you press Apply; the next Build uses it.",
  );
  // the words after Apply and after Undo name the room, old and new seats, and the next Build
  assert.equal(R.savedLine(plan.rows[0]), "Saved HBH 1006: 38 seats → 40 seats. The next Build uses it.");
  assert.equal(R.undoneLine(plan.rows[0]), "Undone: HBH 1006 is back at 38 seats. The next Build uses it.");
  // a saved capacity already there: `expect` is it (the save skips the room when someone changed it since)
  const again = R.roomPlanOf({ kind: "room_set", room: "hbh 1006", seats: 45 }, world([cap("HBH 1006", 40)]), true);
  assert.deepEqual(again.plan.rows.map((x) => [x.before, x.after, x.action, x.expect]), [[40, 45, 45, 40]]);
  assert.match(again.plan.intro, /^HBH 1006: 40 seats → 45 seats \(the files say 38; a saved capacity wins/);
  // the files' own number again clears the saved capacity instead of keeping an override nobody needs
  const back = R.roomPlanOf({ kind: "room_set", room: "HBH 1006", seats: 38 }, world([cap("HBH 1006", 40)]), true);
  assert.deepEqual(back.plan.rows.map((x) => [x.before, x.after, x.action, x.expect]), [[40, 38, null, 40]]);
  assert.match(back.plan.intro, /^HBH 1006: 40 seats → 38 seats \(the files' number; the saved capacity is cleared\)\. Section limits: 95-703 A 40 → 38/);
  // below a section's count: red, and said
  const low = R.roomPlanOf({ kind: "room_set", room: "HBH 1006", seats: 2 }, world(), true);
  assert.equal(low.plan.rows[0].red, true);
  assert.match(low.plan.intro, /95-703 A 38 → 2 \(3 taken\).*In red: the new seats are below a section's current count\./);
  // a room the sheet lists that nothing uses: no limits to move
  const empty = R.roomPlanOf({ kind: "room_set", room: "HBH 1004", seats: 50 }, world(), true);
  assert.deepEqual(empty.plan.rows.map((x) => [x.before, x.after, x.sections.length]), [[60, 50, 0]]);
  assert.equal(empty.plan.intro, "HBH 1004: 60 seats → 50 seats (the files say 60; a saved capacity wins, for every term of this workspace). Nothing changes until you press Apply; the next Build uses it.");
});

test("set: nothing to change, a bad number, a room the term doesn't know (added), and a read-only caller", () => {
  assert.deepEqual(R.roomPlanOf({ kind: "room_set", room: "HBH 1006", seats: 38 }, world(), true), { answer: "HBH 1006 already has 38 seats (the files). Nothing to change." });
  assert.deepEqual(R.roomPlanOf({ kind: "room_set", room: "HBH 1006", seats: 40 }, world([cap("HBH 1006", 40)]), true), { answer: "HBH 1006 already has 40 seats (saved capacity; the files say 38). Nothing to change." });
  for (const seats of [0, 2001, 2.5]) assert.deepEqual(R.roomPlanOf({ kind: "room_set", room: "HBH 1006", seats }, world(), true), { answer: ROOM_SEATS_ERROR }, String(seats));
  // a room neither the files nor the saved capacities know: "set" adds it, as the Rooms page's Add a room does
  const added = R.roomPlanOf({ kind: "room_set", room: "HBH 2008", seats: 35 }, world(), true);
  assert.equal(added.plan.kind, "add");
  assert.deepEqual(added.plan.rows.map((x) => [x.key, x.room, x.before, x.after, x.action, x.expect, x.isNew]), [["HBH2008", "HBH 2008", null, 35, 35, null, true]]);
  assert.equal(added.plan.intro, 'HBH 2008 isn\'t in this term\'s files or the saved rooms: this adds it with 35 seats, listed as "Added here" on Rooms, for every term of this workspace. Nothing changes until you press Apply; the next Build uses it.');
  assert.equal(R.savedLine(added.plan.rows[0]), "Saved HBH 2008: no seats known → 35 seats. The next Build uses it.");
  // "add" for a room already listed is a set, said so
  const listed = R.roomPlanOf({ kind: "room_add", room: "HBH 1006", seats: 35 }, world(), true);
  assert.equal(listed.plan.kind, "set");
  assert.match(listed.plan.intro, /^HBH 1006 is already listed \(38 seats, the files\): its capacity becomes 35 seats \(the files say 38; a saved capacity wins/);
  assert.deepEqual(R.roomPlanOf({ kind: "room_add", room: "HBH 2008", seats: null }, world(), true), { answer: "How many seats does HBH 2008 have? Say: add room HBH 2008 with 35 seats." });
  // the plan carries the caller's right to apply it (the route's); the read-only words name the seats as they are
  assert.equal(R.roomPlanOf({ kind: "room_set", room: "HBH 1006", seats: 40 }, world(), false).plan.canApply, false);
  assert.equal(R.roomReadOnlyAnswer({ kind: "room_set", room: "HBH 1006", seats: 40 }, world(), READ_ONLY_ROOMS), `${READ_ONLY_ROOMS} HBH 1006: 38 seats (the files). Sections in it this term: 95-703 A (limit 38, max 50, 3 taken), 95-703 B (limit 38, max 50, 3 taken), 95-703 C (limit 38, max 50, 0 taken).`);
  assert.equal(R.roomReadOnlyAnswer({ kind: "room_set", room: "HBH 9999", seats: 40 }, world(), READ_ONLY_ROOMS), READ_ONLY_ROOMS);
});

test("remove: only a room added here that nothing uses; a room from the files or one with sections is refused in the Rooms page's words", () => {
  const added = world([cap("HBH 2008", 35)]);
  const r = R.roomPlanOf({ kind: "room_remove", room: "hbh-2008" }, added, true);
  assert.equal(r.plan.kind, "remove");
  assert.deepEqual(r.plan.rows.map((x) => [x.key, x.room, x.before, x.after, x.action, x.expect, x.red, x.isNew]), [["HBH2008", "HBH 2008", 35, null, null, 35, false, false]]);
  assert.equal(r.plan.intro, "Removes HBH 2008 (added here, 35 seats) from the room list; its saved capacity goes with it. Nothing changes until you press Apply.");
  assert.equal(R.savedLine(r.plan.rows[0]), "Removed HBH 2008 from the room list; its saved capacity went with it.");
  assert.equal(R.undoneLine(r.plan.rows[0]), "Undone: HBH 2008 is back on the room list with 35 seats.");
  // from the files: never removed; with a saved capacity, the way back to the files' number is named
  assert.deepEqual(R.roomPlanOf({ kind: "room_remove", room: "HBH 1006" }, world(), true), { answer: "HBH 1006 is in this term's files, so it can't be removed: a re-upload would bring it straight back." });
  assert.deepEqual(R.roomPlanOf({ kind: "room_remove", room: "HBH 1006" }, world([cap("HBH 1006", 40)]), true), {
    answer: "HBH 1006 is in this term's files, so it can't be removed: a re-upload would bring it straight back. To go back to the files' 38, say: clear HBH 1006's capacity.",
  });
  assert.deepEqual(R.roomPlanOf({ kind: "room_remove", room: "HBH 1004" }, world(), true), { answer: "HBH 1004 is in this term's files, so it can't be removed: a re-upload would bring it straight back." });
  // an added room a section was moved into: move the section first
  const moved = world([cap("HBH 2008", 35)], { rooms: { "95-891 A": { room: "HBH 2008" } } });
  assert.deepEqual(R.roomPlanOf({ kind: "room_remove", room: "HBH 2008" }, moved, true), {
    answer: "HBH 2008 has 1 section in it this term (95-891 A); move them to another room first (Rooms › Sections), then remove the room.",
  });
  assert.deepEqual(R.roomPlanOf({ kind: "room_remove", room: "HBH 9999" }, world(), true), { answer: R.roomNotFound("HBH 9999") });
  assert.equal(R.roomNotFound("HBH 9999"), 'I don\'t see a room called HBH 9999 in this term\'s files or the saved rooms. Say "what rooms do we have" for the list.');
});

test("PR #131 review (Codex): a room on file for the workspace that nothing uses is removed through the Rooms page's own Remove, on a term with no files and on one whose files name it too", () => {
  const sheet = { rooms: [{ room: "HBH 1004", seats: 60 }, { room: "HBH 1006", seats: 38 }], filename: "Rooms.xlsx", termId: "t1", termName: "Fall 2027", datasetId: "ds1", uploadedBy: "erin@school.edu", uploadedAt: "2026-11-05T00:00:00.000Z" };
  // a new term: no files of its own, the rooms on file are its rooms
  const fresh = { ds: null, sheet, caps: [] };
  const r = R.roomPlanOf({ kind: "room_remove", room: "hbh-1004" }, fresh, true);
  assert.equal(r.plan.kind, "remove");
  assert.deepEqual(r.plan.rows, [{ key: "HBH1004", room: "HBH 1004", before: 60, after: null, action: null, expect: null, sections: [], red: false, isNew: false, onFile: true }]);
  assert.equal(r.plan.intro, "Takes HBH 1004 (60 seats on file) off the rooms on file for every later term. Nothing changes until you press Apply.");
  assert.equal(R.savedLine(r.plan.rows[0]), "Removed HBH 1004 from the rooms on file; every later term starts without it. To bring it back, say: add room HBH 1004 with 60 seats.");
  // with a saved capacity: it goes with the room, and the row's `before` and `expect` are the saved seats
  const saved = R.roomPlanOf({ kind: "room_remove", room: "HBH 1004" }, { ...fresh, caps: [cap("HBH 1004", 50)] }, true);
  assert.deepEqual([saved.plan.rows[0].before, saved.plan.rows[0].expect, saved.plan.rows[0].onFile], [50, 50, true]);
  assert.equal(saved.plan.intro, "Takes HBH 1004 (60 seats on file, saved capacity 50) off the rooms on file for every later term; its saved capacity goes with it. Nothing changes until you press Apply.");
  // the reads on a new term say where its rooms come from
  assert.equal(R.roomSeatsAnswer("HBH 1004", fresh), "HBH 1004: 60 seats (the rooms on file). No section of this term meets in it.");
  assert.match(R.roomListAnswer(fresh, "Fall 2026"), /^2 rooms this term:\nHBH 1004: 60 seats · no section this term\nHBH 1006: 38 seats · no section this term$/);
  // the term whose files name the room too: the Rooms page offers Remove and says its files keep it; a room with
  // sections in it says to move them first, on file or not
  const both = world([], { sheet });
  assert.equal(R.roomPlanOf({ kind: "room_remove", room: "HBH 1004" }, both, true).plan.intro, "Takes HBH 1004 (60 seats on file) off the rooms on file for every later term; this term's files keep it until their next upload. Nothing changes until you press Apply.");
  assert.deepEqual(R.roomPlanOf({ kind: "room_remove", room: "HBH 1006" }, both, true), { answer: R.roomInUse("HBH 1006", ["95-703 A", "95-703 B", "95-703 C"]) });
  // a room only the term's files name keeps the refusal; a room added here is still cleared, never "removed from file"
  assert.deepEqual(R.roomPlanOf({ kind: "room_remove", room: "HBH 2010" }, both, true), { answer: "HBH 2010 is in this term's files, so it can't be removed: a re-upload would bring it straight back." });
  assert.equal(R.roomPlanOf({ kind: "room_remove", room: "HBH 2008" }, world([cap("HBH 2008", 35)], { sheet }), true).plan.rows[0].onFile, undefined);
});

test("clear: the saved capacity goes and the files' seats stand; an added room nothing uses leaves the list", () => {
  const r = R.roomPlanOf({ kind: "room_clear", room: "HBH 1006" }, world([cap("HBH 1006", 40)]), true);
  assert.equal(r.plan.kind, "clear");
  assert.deepEqual(r.plan.rows.map((x) => [x.before, x.after, x.action, x.expect, x.red]), [[40, 38, null, 40, false]]);
  assert.deepEqual(r.plan.rows[0].sections.map((s) => [s.key, s.limitBefore, s.limitAfter]), [["95-703 A", 40, 38], ["95-703 B", 40, 38], ["95-703 C", 40, 38]]);
  assert.equal(r.plan.intro, "HBH 1006: 40 seats → 38 seats (back to the files' number). Section limits: 95-703 A 40 → 38, 95-703 B 40 → 38, 95-703 C 40 → 38. Nothing changes until you press Apply; the next Build uses it.");
  assert.equal(R.savedLine(r.plan.rows[0]), "Saved HBH 1006: 40 seats → 38 seats. The next Build uses it.");
  assert.deepEqual(R.roomPlanOf({ kind: "room_clear", room: "HBH 1006" }, world(), true), { answer: "HBH 1006 has no saved capacity; the files' 38 is in use. Nothing to change." });
  const gone = R.roomPlanOf({ kind: "room_clear", room: "HBH 2008" }, world([cap("HBH 2008", 35)]), true);
  assert.equal(gone.plan.kind, "remove");
  assert.deepEqual(gone.plan.rows.map((x) => [x.before, x.after, x.action, x.expect]), [[35, null, null, 35]]);
  assert.match(gone.plan.intro, /^HBH 2008 was added here with 35 seats and the files don't know it: clearing its capacity removes it from the room list\./);
  // a section moved into an added room: clearing keeps the room (the section is in it) and holds it to the max alone
  const moved = world([cap("HBH 2008", 35)], { rooms: { "95-891 A": { room: "HBH 2008" } } });
  const kept = R.roomPlanOf({ kind: "room_clear", room: "HBH 2008" }, moved, true);
  assert.equal(kept.plan.kind, "clear");
  assert.deepEqual(kept.plan.rows.map((x) => [x.before, x.after, x.action]), [[35, null, null]]);
  assert.deepEqual(kept.plan.rows[0].sections.map((s) => [s.key, s.limitBefore, s.limitAfter]), [["95-891 A", 10, 10]]);
  assert.match(kept.plan.intro, /^HBH 2008: 35 seats → no seats known \(the files give it no seats: the sections in it are held to their max alone\)\. No section limit changes\./);
});

// ---------- the reads ----------

test("the room list and one room's seats read as the Rooms page does", () => {
  assert.equal(
    R.roomListAnswer(world([cap("HBH 1006", 40), cap("HBH 2008", 35)]), "Fall 2027"),
    [
      "4 rooms this term (2 with a saved capacity, 1 added here):",
      "HBH 1004: 60 seats · no section this term",
      "HBH 1006: 40 seats (saved; the files say 38) · 95-703 A, 95-703 B, 95-703 C",
      "HBH 2008: 35 seats (added here) · no section this term",
      "HBH 2010: 20 seats · 95-891 A",
    ].join("\n"),
  );
  assert.equal(R.roomSeatsAnswer("hbh 1006", world()), "HBH 1006: 38 seats (the files). Sections in it this term: 95-703 A (limit 38, max 50, 3 taken), 95-703 B (limit 38, max 50, 3 taken), 95-703 C (limit 38, max 50, 0 taken).");
  assert.equal(R.roomSeatsAnswer("HBH 1006", world([cap("HBH 1006", 40)])), "HBH 1006: 40 seats (saved capacity; the files say 38). Sections in it this term: 95-703 A (limit 40, max 50, 3 taken), 95-703 B (limit 40, max 50, 3 taken), 95-703 C (limit 40, max 50, 0 taken).");
  assert.equal(R.roomSeatsAnswer("HBH 1004", world()), "HBH 1004: 60 seats (the files). No section of this term meets in it.");
  assert.equal(R.roomSeatsAnswer("HBH 2008", world([cap("HBH 2008", 35)])), "HBH 2008: 35 seats (saved capacity, added here). No section of this term meets in it.");
  assert.equal(R.roomSeatsAnswer("HBH 9999", world()), R.roomNotFound("HBH 9999"));
  assert.equal(R.roomAnswer({ kind: "room_seats", room: "HBH 1004" }, world(), "Fall 2027"), R.roomSeatsAnswer("HBH 1004", world()));
  // no files and nothing saved: how to start
  assert.equal(R.roomListAnswer({ ds: null, caps: [] }, "Fall 2027"), "Fall 2027 has no rooms on file yet: no section names a room, the files have no room sheet, and no room capacity is saved. Add one with: add room HBH 1006 with 30 seats.");
  // a placeholder room counts its sections, never seats
  const tba = dataset();
  tba.sections = tba.sections.map((s) => (s.course === "93-801" ? { ...s, room: "TBA" } : s));
  const lines = R.roomListAnswer({ ds: tba, caps: [] }, "Fall 2027").split("\n");
  assert.equal(lines.at(-1), "1 section with no room (TBA).");
  assert.equal(R.roomSeatsAnswer("TBA", { ds: tba, caps: [] }), "TBA is a placeholder, not a room: 1 section this term has no room (93-801 A).");
  // more rooms than one answer lists
  const many = dataset();
  many.rooms = Array.from({ length: R.ROOM_LIST_MAX + 5 }, (_, i) => ({ room: `GHC ${1000 + i}`, seats: 20 }));
  const big = R.roomListAnswer({ ds: many, caps: [] }, "Fall 2027").split("\n");
  assert.equal(big.at(-1), "…and 7 more (see Rooms).");
  assert.equal(big.length, 1 + R.ROOM_LIST_MAX + 1);
});

test("seatsTakenOf: the files' enrolled plus the run's placed students, by section key", () => {
  const ds = dataset();
  ds.sections[0].enrolled = 2; // 95-703 A: 2 outside the run
  const taken = R.seatsTakenOf(ds, fx.assignments());
  assert.deepEqual([...taken].filter(([k]) => k.startsWith("95-703")), [["95-703 A", 5], ["95-703 B", 3], ["95-703 C", 0]]);
});

// ---------- 2026-11-19 (review of #157): the term's seats for a room the files name without any ----------

test("a room the files name without seats: Ask says the term's seats and the limits the Rooms page and the build use", async () => {
  const { roomRows, roomSheetPlan, termSeatsSheet } = await import("./rooms.ts");
  // t1's files put 90-819 A (max 40) in HBH 3000 with no seats; another term's workbook on file gives it 30
  const ds = { v: 1, recordsMax: true, students: [], programs: [], exemptions: {}, sections: [{ course: "90-819", section: "A", title: "Synthetic course", units: 12, mini: "F", meetings: [{ days: "MW", start: 570, end: 650 }], capacity: 40, maxEnrollment: 40, enrolled: 0, room: "HBH 3000" }] };
  const sheet = { rooms: [{ room: "HBH 3000", seats: 30 }], termId: "t2", filename: "Room_Capacity.xlsx" };
  const w = (caps = [], extra = {}) => ({ ds, sheet, caps, termId: "t1", enrolled: new Map([["90-819 A", 0]]), ...extra });
  const termSheet = termSeatsSheet(ds, sheet, "t1");

  // the Rooms page's row carries the number, and Ask reads the same row
  const page = roomRows(ds, [], undefined, undefined, termSheet).find((r) => r.key === "HBH3000");
  assert.deepEqual([page.sheetSeats, page.termSeats, page.sections], [null, 30, [{ key: "90-819 A", limit: 30, maxEnrollment: 40 }]]);
  assert.equal(R.roomSeatsAnswer("HBH 3000", w()), "HBH 3000: 30 seats (the rooms on file). Sections in it this term: 90-819 A (limit 30, max 40, 0 taken).");
  assert.match(R.roomListAnswer(w(), "Spring 2027"), /^HBH 3000: 30 seats \(the rooms on file\) · 90-819 A$/m);

  // a set: a raise from 30, never "no seats known → 35" with the limit going down from 40
  const set = R.roomPlanOf({ kind: "room_set", room: "HBH 3000", seats: 35 }, w(), true).plan;
  assert.deepEqual(set.rows, [{ key: "HBH3000", room: "HBH 3000", before: 30, after: 35, action: 35, expect: null, sections: [{ key: "90-819 A", limitBefore: 30, limitAfter: 35, enrolled: 0 }], red: false, isNew: false }]);
  assert.equal(set.intro, `HBH 3000: 30 seats → 35 seats (the rooms on file say 30; a saved capacity wins, for every term of this workspace). Section limits: 90-819 A 30 → 35. ${R.NEXT_BUILD}`);
  // the same number is still a save (what Apply sends is worked out as before), said as it is
  const same = R.roomPlanOf({ kind: "room_set", room: "HBH 3000", seats: 30 }, w(), true).plan;
  assert.deepEqual([same.rows[0].before, same.rows[0].after, same.rows[0].action], [30, 30, 30]);

  // a clear with 35 saved: back to the 30 the next build uses, not "held to their max alone, 35 → 40"
  const clear = R.roomPlanOf({ kind: "room_clear", room: "HBH 3000" }, w([cap("HBH 3000", 35)]), true).plan;
  assert.deepEqual(clear.rows, [{ key: "HBH3000", room: "HBH 3000", before: 35, after: 30, action: null, expect: 35, sections: [{ key: "90-819 A", limitBefore: 35, limitAfter: 30, enrolled: 0 }], red: false, isNew: false }]);
  assert.equal(clear.intro, `HBH 3000: 35 seats → 30 seats (the files give it no seats: back to the rooms on file' number). Section limits: 90-819 A 35 → 30. ${R.NEXT_BUILD}`);
  assert.equal(R.roomSeatsAnswer("HBH 3000", w([cap("HBH 3000", 35)])), "HBH 3000: 35 seats (saved capacity; the rooms on file say 30). Sections in it this term: 90-819 A (limit 35, max 40, 0 taken).");
  assert.deepEqual(R.roomPlanOf({ kind: "room_clear", room: "HBH 3000" }, w(), true), { answer: "HBH 3000 has no saved capacity; the rooms on file' 30 is in use. Nothing to change." });

  // the sheet card (AskRoomSheet.tsx) reads the same seats
  const card = roomSheetPlan(ds, [], [{ room: "HBH 3000", seats: 35 }], { termSheet });
  assert.deepEqual([card.rows[0].before, card.rows[0].sections], [30, [{ key: "90-819 A", limitBefore: 30, limitAfter: 35, enrolled: 0 }]]);
  assert.deepEqual(roomSheetPlan(ds, [], [], { termSheet }).notInFile, [{ room: "HBH 3000", seats: 30 }]);

  // without the term's id (an older caller): as before
  assert.equal(R.roomSeatsAnswer("HBH 3000", w([], { termId: undefined })), "HBH 3000: no seats known (no seats known). Sections in it this term: 90-819 A (limit 40, max 40, 0 taken).");
});
