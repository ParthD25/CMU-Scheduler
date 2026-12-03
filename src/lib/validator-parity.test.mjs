// node --test src/lib/validator-parity.test.mjs — 2026-11-09: ONE validator in two languages. scheduler/validator.py
// (the engine's authority: placement, the Python move ops, the later repair search) and src/lib/validator.ts (the
// save gate in store.ts createVersion: Review's move / swap / add, an Ask batch) must name the same reason codes and
// give the same verdict on every placement case here. The Python side is run through the real module on a dataset
// read by webapi.dataset_from_json, so a change to either copy fails this file.
// The one documented difference is pinned as its own test: the room raise (a section past its max inside a
// bigger room) is a note in Python (past_max_within_room) and a seat reason on a person's save (over_max, confirmed
// by section key). docs/HANDOFF.md, "The validator".
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const V = await import("./validator.ts");
const { roomAcceptKey, sectionGroupLoads } = await import("./over-max.ts");

const python = existsSync(".venv/bin/python") ? ".venv/bin/python" : existsSync(".venv/Scripts/python.exe") ? ".venv/Scripts/python.exe" : "python";
const run = (code, input) => {
  const out = spawnSync(python, ["-c", code], { input: JSON.stringify(input ?? null), encoding: "utf8", env: { ...process.env, PYTHONUTF8: "1" } });
  assert.equal(out.status, 0, out.stderr);
  return JSON.parse(out.stdout);
};

const M = (days, start, end) => ({ days, start, end });
/** A section as the app holds it (camelCase); `py` turns it into Dataset JSON v1 for the engine. */
const S = (course, section, meetings, extra = {}) => ({ course, section, title: "", units: 12, mini: "F", meetings, capacity: 0, enrolled: 0, ...extra });
const py = ({ roomCapacity, maxEnrollment, ...s }) => ({
  ...s,
  ...(roomCapacity ? { room_capacity: roomCapacity } : {}),
  ...(maxEnrollment ? { max_enrollment: maxEnrollment } : {}),
});
const MW9 = [M("MW", 540, 620)];
const TR9 = [M("TR", 540, 620)];
const F9 = [M("F", 540, 620)];

/** [name, sections, assignments, [student, section key, course?], blocking codes, note codes] — written out by hand. */
const CASES = [
  ["a free seat, no other course", [S("90-710", "A", MW9, { capacity: 5 })], [], ["s1", "90-710 A"], [], []],
  ["Monday overlap with another course", [S("90-710", "A", MW9), S("90-720", "A", [M("M", 600, 680)])], [["s1", "90-720", "90-720 A", false]], ["s1", "90-710 A"], ["clash_mon_thu"], []],
  ["Thursday overlap with another course", [S("90-710", "A", TR9), S("90-720", "A", [M("R", 560, 640)])], [["s1", "90-720", "90-720 A", false]], ["s1", "90-710 A"], ["clash_mon_thu"], []],
  ["two clashes are two reasons, one code", [S("90-710", "A", [M("MT", 540, 620)]), S("90-720", "A", [M("M", 540, 620)]), S("90-730", "A", [M("T", 540, 620)])], [["s1", "90-720", "90-720 A", false], ["s1", "90-730", "90-730 A", false]], ["s1", "90-710 A"], ["clash_mon_thu"], []],
  ["touching intervals do not clash", [S("90-710", "A", MW9), S("90-720", "A", [M("MW", 620, 700)])], [["s1", "90-720", "90-720 A", false]], ["s1", "90-710 A"], [], []],
  ["a Friday overlap is allowed and noted", [S("90-710", "A", F9), S("90-720", "A", F9)], [["s1", "90-720", "90-720 A", false]], ["s1", "90-710 A"], [], ["friday_overlap"]],
  ["Monday clash and Friday overlap together", [S("90-710", "A", [M("MF", 540, 620)]), S("90-720", "A", [M("MF", 540, 620)])], [["s1", "90-720", "90-720 A", false]], ["s1", "90-710 A"], ["clash_mon_thu"], ["friday_overlap"]],
  ["mini 1 and mini 2 at the same clock do not clash", [S("90-710", "A", MW9, { mini: "1" }), S("90-720", "A", MW9, { mini: "2" })], [["s1", "90-720", "90-720 A", false]], ["s1", "90-710 A"], [], []],
  ["a mini clashes with a full-semester section", [S("90-710", "A", MW9, { mini: "2" }), S("90-720", "A", MW9)], [["s1", "90-720", "90-720 A", false]], ["s1", "90-710 A"], ["clash_mon_thu"], []],
  ["a section with no time is noted, never a clash", [S("90-710", "A", []), S("90-720", "A", MW9)], [["s1", "90-720", "90-720 A", false]], ["s1", "90-710 A"], [], ["time_tba"]],
  ["the student's other section has no time", [S("90-710", "A", MW9), S("90-720", "A", [])], [["s1", "90-720", "90-720 A", false]], ["s1", "90-710 A"], [], []],
  ["another student's seats do not clash with mine", [S("90-710", "A", MW9), S("90-720", "A", MW9)], [["s2", "90-720", "90-720 A", false]], ["s1", "90-710 A"], [], []],
  ["the section is full at its own max", [S("90-710", "A", MW9, { capacity: 2 })], [["s2", "90-710", "90-710 A", false], ["s3", "90-710", "90-710 A", false]], ["s1", "90-710 A"], ["over_max"], []],
  ["prior enrollment counts against the max", [S("90-710", "A", MW9, { capacity: 3, enrolled: 3 })], [], ["s1", "90-710 A"], ["over_max"], []],
  ["one seat left under the max", [S("90-710", "A", MW9, { capacity: 3, enrolled: 1 })], [["s2", "90-710", "90-710 A", false]], ["s1", "90-710 A"], [], []],
  ["no max on file never blocks", [S("90-710", "A", MW9, { enrolled: 400 })], [], ["s1", "90-710 A"], [], []],
  ["onto the section already held changes no seat", [S("90-710", "A", MW9, { capacity: 1 })], [["s1", "90-710", "90-710 A", false]], ["s1", "90-710 A"], [], []],
  ["a move within the course gives the held seat back", [S("90-710", "A", MW9, { capacity: 1 }), S("90-710", "B", TR9, { capacity: 1 })], [["s1", "90-710", "90-710 A", false]], ["s1", "90-710 B"], [], []],
  ["a move within the course into a full sibling", [S("90-710", "A", MW9, { capacity: 1 }), S("90-710", "B", TR9, { capacity: 1 })], [["s1", "90-710", "90-710 A", false], ["s2", "90-710", "90-710 B", false]], ["s1", "90-710 B"], ["over_max"], []],
  ["a move within the course never clashes with the seat it leaves", [S("90-710", "A", MW9), S("90-710", "B", MW9)], [["s1", "90-710", "90-710 A", false]], ["s1", "90-710 B"], [], []],
  ["a clash and a full section are both named", [S("90-710", "A", MW9, { capacity: 1 }), S("90-720", "A", MW9)], [["s1", "90-720", "90-720 A", false], ["s2", "90-710", "90-710 A", false]], ["s1", "90-710 A"], ["clash_mon_thu", "over_max"], []],
  // one room, one moment, two sections: the room's seats bind before either max (strictly tighter, never a tie)
  ["a shared room full before either max", [S("90-710", "A", MW9, { capacity: 4, maxEnrollment: 4, room: "HBH 1002", roomCapacity: 4 }), S("90-720", "A", MW9, { capacity: 4, maxEnrollment: 4, room: "HBH 1002", roomCapacity: 4 })], [["s2", "90-710", "90-710 A", false], ["s3", "90-710", "90-710 A", false], ["s4", "90-720", "90-720 A", false], ["s5", "90-720", "90-720 A", false]], ["s1", "90-710 A"], ["over_room"], []],
  ["a shared room with a seat left", [S("90-710", "A", MW9, { capacity: 4, maxEnrollment: 4, room: "HBH 1002", roomCapacity: 4 }), S("90-720", "A", MW9, { capacity: 4, maxEnrollment: 4, room: "HBH 1002", roomCapacity: 4 })], [["s2", "90-710", "90-710 A", false], ["s4", "90-720", "90-720 A", false], ["s5", "90-720", "90-720 A", false]], ["s1", "90-710 A"], [], []],
  // 2026-11-09 (the owner's rule): a full room is the room in both languages, even when the max runs out at the same
  // time (a tie used to read as the max); the room is the limit no confirmation passes
  ["alone in a room no bigger than its max: the room", [S("90-710", "A", MW9, { capacity: 4, maxEnrollment: 4, enrolled: 4, room: "HBH 1002", roomCapacity: 4 })], [], ["s1", "90-710 A"], ["over_room"], []],
  ["alone in a room smaller than its typed max: the room", [S("95-796", "D1", MW9, { mini: "1", capacity: 40, maxEnrollment: 44, enrolled: 40, room: "HBH 1206", roomCapacity: 40 })], [], ["s1", "95-796 D1"], ["over_room"], []],
  ["the max full, its room with seats left: the max", [S("90-710", "A", MW9, { capacity: 4, maxEnrollment: 4, enrolled: 4, room: "HBH 1002", roomCapacity: 9 })], [], ["s1", "90-710 A"], ["over_max"], []],
  ["a shared room that fills as the section does: the room", [S("90-710", "A", MW9, { capacity: 4, maxEnrollment: 4, enrolled: 4, room: "HBH 1002", roomCapacity: 5 }), S("90-720", "A", MW9, { capacity: 4, maxEnrollment: 4, enrolled: 1, room: "HBH 1002", roomCapacity: 5 })], [], ["s1", "90-710 A"], ["over_room"], []],
  ["a full shared room whose section is also at its max: the room", [S("90-710", "A", MW9, { capacity: 10, maxEnrollment: 10, enrolled: 10, room: "HBH 1002", roomCapacity: 20 }), S("90-720", "A", MW9, { capacity: 15, maxEnrollment: 15, enrolled: 10, room: "HBH 1002", roomCapacity: 20 })], [], ["s1", "90-710 A"], ["over_room"], []],
  ["mini 1 and mini 2 in one room never add up", [S("90-710", "A", MW9, { mini: "1", capacity: 30, maxEnrollment: 30, enrolled: 30, room: "HBH 1206", roomCapacity: 30 }), S("90-720", "A", MW9, { mini: "2", capacity: 30, maxEnrollment: 40, enrolled: 29, room: "HBH 1206", roomCapacity: 30 })], [], ["s1", "90-720 A"], [], []],
  ["25 at 8-12 and 30 at 1-3 in 30 seats: two moments", [S("90-710", "A", [M("MW", 480, 720)], { capacity: 30, maxEnrollment: 30, enrolled: 25, room: "HBH 1206", roomCapacity: 30 }), S("90-720", "A", [M("MW", 780, 900)], { capacity: 30, maxEnrollment: 30, enrolled: 29, room: "HBH 1206", roomCapacity: 30 })], [], ["s1", "90-720 A"], [], []],
  ["overlapping minutes are one moment, whatever the start", [S("90-710", "A", [M("MW", 480, 720)], { capacity: 30, maxEnrollment: 30, enrolled: 25, room: "HBH 1206", roomCapacity: 30 }), S("90-720", "A", [M("MW", 660, 780)], { capacity: 30, maxEnrollment: 30, enrolled: 5, room: "HBH 1206", roomCapacity: 30 })], [], ["s1", "90-720 A"], ["over_room"], []],
  ["a Friday meeting counts for the room", [S("90-710", "A", F9, { capacity: 30, maxEnrollment: 30, enrolled: 25, room: "HBH 1206", roomCapacity: 30 }), S("90-720", "A", F9, { capacity: 30, maxEnrollment: 30, enrolled: 5, room: "HBH 1206", roomCapacity: 30 })], [], ["s1", "90-720 A"], ["over_room"], []],
  ["a placeholder room never pools", [S("90-710", "A", MW9, { capacity: 30, maxEnrollment: 30, enrolled: 25, room: "TBA", roomCapacity: 30 }), S("90-720", "A", MW9, { capacity: 30, maxEnrollment: 30, enrolled: 5, room: "TBA", roomCapacity: 30 })], [], ["s1", "90-720 A"], [], []],
  ["the same room from the partner with seats under its max: the room", [S("90-710", "A", MW9, { capacity: 10, maxEnrollment: 10, enrolled: 10, room: "HBH 1002", roomCapacity: 20 }), S("90-720", "A", MW9, { capacity: 15, maxEnrollment: 15, enrolled: 10, room: "HBH 1002", roomCapacity: 20 })], [], ["s1", "90-720 A"], ["over_room"], []],
  // the held seat is given back before the target is read: the shared room is 10 / 10 WITH s1 in it, 9 / 10 without
  ["a move within a shared room gives the held seat back to the room", [S("90-710", "A", MW9, { capacity: 6, maxEnrollment: 6, enrolled: 4, room: "HBH 1002", roomCapacity: 10 }), S("90-710", "B", MW9, { capacity: 6, maxEnrollment: 6, enrolled: 5, room: "HBH 1002", roomCapacity: 10 })], [["s1", "90-710", "90-710 A", false]], ["s1", "90-710 B"], [], []],
  ["another student into that full shared room", [S("90-710", "A", MW9, { capacity: 6, maxEnrollment: 6, enrolled: 4, room: "HBH 1002", roomCapacity: 10 }), S("90-710", "B", MW9, { capacity: 6, maxEnrollment: 6, enrolled: 5, room: "HBH 1002", roomCapacity: 10 })], [["s1", "90-710", "90-710 A", false]], ["s2", "90-710 B"], ["over_room"], []],
  // a room already past its seats (2 + 2 enrolled + s1 = 5 in 4 seats): a move between two of its sections at that
  // moment adds nobody to it (the save gate's roomPushes refuses only a moment that grows), so the move reads the max,
  // which a person may confirm; into it from another moment it is the room. (With 4 already in A alone, A's own
  // students pass the seats when s1 joins them: that is the room in both languages, as roomPushes reads it.)
  ["a move within a room already past its seats: the max, not the room", [S("10-100", "A", MW9, { capacity: 4, maxEnrollment: 10, enrolled: 2, room: "HBH 1002", roomCapacity: 4 }), S("10-100", "B", MW9, { capacity: 4, maxEnrollment: 10, enrolled: 2, room: "HBH 1002", roomCapacity: 4 })], [["s1", "10-100", "10-100 B", false]], ["s1", "10-100 A"], ["over_max"], []],
  ["into that room from another moment: the room", [S("10-100", "A", MW9, { capacity: 4, maxEnrollment: 10, enrolled: 2, room: "HBH 1002", roomCapacity: 4 }), S("10-100", "B", MW9, { capacity: 4, maxEnrollment: 10, enrolled: 2, room: "HBH 1002", roomCapacity: 4 }), S("10-100", "C", TR9, { capacity: 10, maxEnrollment: 10 })], [["s1", "10-100", "10-100 B", false], ["s2", "10-100", "10-100 C", false]], ["s2", "10-100 A"], ["over_room"], []],
  ["into A when A's own students already fill the room: the room", [S("10-100", "A", MW9, { capacity: 4, maxEnrollment: 10, enrolled: 4, room: "HBH 1002", roomCapacity: 4 }), S("10-100", "B", MW9, { capacity: 4, maxEnrollment: 10, room: "HBH 1002", roomCapacity: 4 })], [["s1", "10-100", "10-100 B", false]], ["s1", "10-100 A"], ["over_room"], []],
  ["not a section", [S("90-710", "A", MW9)], [], ["s1", "90-710 Z"], ["unknown_section"], []],
  ["a section of another course", [S("90-710", "A", MW9), S("90-720", "A", TR9)], [], ["s1", "90-720 A", "90-710"], ["wrong_course"], []],
];

const PY = `import json, sys
from scheduler import validator
from scheduler.webapi import dataset_from_json, schedule_from_json
out = []
for sections, rows, (aid, key, *course) in json.load(sys.stdin):
    ids = sorted({r[0] for r in rows} | {aid})
    ds = dataset_from_json({"v": 1, "records_max": True, "sections": sections, "programs": [], "exemptions": {},
                            "students": [{"andrew_id": a, "program": "P", "name": ""} for a in ids]})
    sch, _ = schedule_from_json(rows, [], ds)
    v = validator.check_placement(ds, sch, aid, key, course=course[0] if course else None, policy=validator.staff_policy())
    out.append([list(v.codes), list(v.note_codes)])
print(json.dumps(out))`;

test("the reason codes are the same strings, in the same order, in both modules", () => {
  const [blocking, informational, codes] = run("import json\nfrom scheduler import validator as v\nprint(json.dumps([v.BLOCKING, v.INFORMATIONAL, v.CODES]))");
  assert.deepEqual([...V.BLOCKING], blocking);
  assert.deepEqual([...V.INFORMATIONAL], informational);
  assert.deepEqual([...V.CODES], codes);
  assert.equal(new Set(codes).size, codes.length, "every code is named once");
});

test("checkPlacement gives the verdict written beside each case", () => {
  for (const [name, sections, rows, [aid, key, course], codes, notes] of CASES) {
    const v = V.checkPlacement({ sections }, rows, aid, key, course);
    assert.deepEqual(V.codesOf(v), codes, name);
    assert.deepEqual(V.noteCodesOf(v), notes, `${name} (notes)`);
    assert.equal(v.ok, !codes.length, `${name} (ok)`);
  }
});

test("the engine's validator (check_placement, a person's move, through Python) gives the same verdict on every case", () => {
  const engine = run(PY, CASES.map(([, sections, rows, placement]) => [sections.map(py), rows, placement]));
  CASES.forEach(([name, , , , codes, notes], i) => {
    assert.deepEqual(engine[i][0], codes, `engine, ${name}`);
    assert.deepEqual(engine[i][1], notes, `engine, ${name} (notes)`);
  });
});

test("a move within a room already past its seats: the save gate adds no room either (the move op and the save agree)", () => {
  const secs = (a) => [S("10-100", "A", MW9, { capacity: 4, maxEnrollment: 10, enrolled: a, room: "HBH 1002", roomCapacity: 4 }), S("10-100", "B", MW9, { capacity: 4, maxEnrollment: 10, enrolled: 4 - a, room: "HBH 1002", roomCapacity: 4 })];
  const before = [["s1", "10-100", "10-100 B", false]];
  const after = [["s1", "10-100", "10-100 A", false]];
  const pushes = (a) => V.roomPushes(sectionGroupLoads(secs(a), before), sectionGroupLoads(secs(a), after), secs(a)).map((r) => r.label);
  assert.deepEqual(pushes(2), [], "5 in 4 seats before and after: nothing grows");
  assert.deepEqual(pushes(4), ["HBH 1002 · 10-100 A"], "A's own students pass the seats: A's moment grows");
});

// 2026-11-20 (review): a room confirm names ONE moment. A save that grows two moments in one room past its seats is
// asked about both, each by its own key; confirming one, or a section-max key, leaves the other a reason.
test("two grown moments in one room: each is its own push and its own confirm; the section-max tick never waives one", () => {
  const R = { room: "HBH 1002", roomCapacity: 10 };
  // one move: 90-710 A meets MW and F in the room; B shares MW, C shares F
  const one = [S("90-710", "A", [...MW9, ...F9], { ...R, enrolled: 2, capacity: 50 }), S("90-720", "B", MW9, { ...R, enrolled: 9, capacity: 50 }), S("90-730", "C", F9, { ...R, enrolled: 8, capacity: 50 })];
  const moved = [["s1", "90-710", "90-710 A", true]];
  const keys = V.movePushes({ sections: one }, [], "s1", "90-710", "90-710 A").map(V.roomPushKey);
  assert.deepEqual(keys, ["HBH 1002 · 90-710 A + 90-720 B 12/10", "HBH 1002 · 90-710 A + 90-730 C 11/10"], "the panel shows both moments");
  const [was1, now1] = [sectionGroupLoads(one, []), sectionGroupLoads(one, moved)];
  assert.deepEqual(V.codesOf(V.saveSeats(was1, now1, one, new Set(), new Set([keys[0]]))), ["over_room"], "the worst moment alone leaves the other asked");
  const both = V.saveSeats(was1, now1, one, new Set(), new Set(keys));
  assert.deepEqual([both.ok, both.notes.map((n) => roomAcceptKey({ key: n.room.label, load: n.room.load, capacity: n.room.seats }))], [true, keys], "both confirmed: both recorded");
  // a batch: two sections at different times in a 3-seat room
  const two = [S("90-710", "A", MW9, { room: "HBH 1002", roomCapacity: 3, enrolled: 3, capacity: 10 }), S("90-720", "A", TR9, { room: "HBH 1002", roomCapacity: 3, enrolled: 3, capacity: 10 })];
  const batch = [["s1", "90-710", "90-710 A", true], ["s2", "90-710", "90-710 A", true], ["s3", "90-720", "90-720 A", true]];
  const [was2, now2] = [sectionGroupLoads(two, []), sectionGroupLoads(two, batch)];
  const k2 = V.roomPushes(was2, now2, two).map(V.roomPushKey);
  assert.deepEqual(k2, ["HBH 1002 · 90-710 A 5/3", "HBH 1002 · 90-720 A 4/3"]);
  const maxTick = V.saveSeats(was2, now2, two, new Set(["90-710 A", "90-720 A"]), new Set([k2[0]]));
  assert.deepEqual([V.codesOf(maxTick), maxTick.reasons.map((r) => r.room?.label)], [["over_room"], ["HBH 1002 · 90-720 A"]], "the max tick never waives the TR moment");
  assert.equal(V.saveSeats(was2, now2, two, new Set(), new Set(k2)).ok, true);
});

test("the documented difference: the room raise is the engine's alone (its occupancy), a note there, a seat reason on a save", () => {
  // max 2, a room of 5 to itself. A person's move reads the max in both languages (over_max, confirmed by section key);
  // only a build that raised the section to its room (Occupancy.raise_to_room) may seat a leftover student, with a note.
  const sections = [S("90-710", "A", MW9, { capacity: 2, maxEnrollment: 2, room: "HBH 1002", roomCapacity: 5 })];
  const rows = [["s2", "90-710", "90-710 A", false], ["s3", "90-710", "90-710 A", false]];
  const v = V.checkPlacement({ sections }, rows, "s1", "90-710 A");
  assert.deepEqual([V.codesOf(v), V.noteCodesOf(v)], [["over_max"], []]);
  assert.deepEqual(run(PY, [[sections.map(py), rows, ["s1", "90-710 A"]]]), [[["over_max"], []]]);
  const code = `import json, sys
from scheduler import validator
from scheduler.occupancy import Occupancy
from scheduler.webapi import dataset_from_json, schedule_from_json
sections, rows = json.load(sys.stdin)
ds = dataset_from_json({"v": 1, "records_max": True, "sections": sections, "programs": [], "exemptions": {},
                        "students": [{"andrew_id": a, "program": "P", "name": ""} for a in ("s1", "s2", "s3", "s4", "s5", "s6")]})
occ = Occupancy(ds)
occ.raise_to_room(ds, {})
out = []
for n in (2, 5):
    sch, _ = schedule_from_json(rows[:n], [], ds)
    v = validator.check_placement(ds, sch, "s1", "90-710 A", occ=occ)
    out.append([list(v.codes), list(v.note_codes)])
print(json.dumps(out))`;
  const five = [...rows, ["s4", "90-710", "90-710 A", false], ["s5", "90-710", "90-710 A", false], ["s6", "90-710", "90-710 A", false]];
  // past the max inside the room: allowed, noted. At the room's seats: never.
  assert.deepEqual(run(code, [sections.map(py), five]), [[[], ["past_max_within_room"]], [["over_room"], []]]);
});

test("the engine names an unknown student; the save gate has no student list to read", () => {
  const code = `import json, sys
from scheduler import validator
from scheduler.webapi import dataset_from_json, schedule_from_json
ds = dataset_from_json({"v": 1, "sections": json.load(sys.stdin), "students": [], "programs": [], "exemptions": {}})
print(json.dumps(list(validator.check_placement(ds, schedule_from_json([], [])[0], "nobody", "90-710 A").codes)))`;
  assert.deepEqual(run(code, [S("90-710", "A", MW9)]), ["unknown_student"]);
});

// --- a save: the two gates store.ts createVersion reads --------------------------------------------------------------

const TWO = { sections: [S("90-710", "A", MW9, { capacity: 1 }), S("90-710", "B", TR9, { capacity: 1 }), S("90-720", "A", MW9), S("90-720", "B", F9), S("90-730", "A", F9)] };

test("saveClashes names only the Monday-to-Thursday clashes the save adds", () => {
  const before = [["s1", "90-720", "90-720 A", false], ["s2", "90-710", "90-710 A", false], ["s2", "90-720", "90-720 A", false]];
  // s2's clash is already in the base version: never a reason on a later save
  assert.deepEqual(V.saveClashes(TWO, before, before), []);
  const after = [...before, ["s1", "90-710", "90-710 A", false]];
  const reasons = V.saveClashes(TWO, before, after);
  assert.deepEqual(reasons.map((r) => [r.code, r.andrewId, [...r.keys].sort()]), [["clash_mon_thu", "s1", ["90-710 A", "90-720 A"]]]);
  assert.deepEqual(V.clashTriples(reasons).map(([a, x, y]) => [a, ...[x, y].sort()]), [["s1", "90-710 A", "90-720 A"]]);
  // limited to the students named
  assert.deepEqual(V.saveClashes(TWO, before, after, ["s2"]), []);
});

test("saveClashes: a Friday overlap is no reason", () => {
  const before = [["s1", "90-720", "90-720 B", false]];
  assert.deepEqual(V.saveClashes(TWO, before, [...before, ["s1", "90-730", "90-730 A", false]]), []);
});

test("saveSeats: a section pushed past its max is a reason until its key is confirmed, then a note", () => {
  const before = [["s2", "90-710", "90-710 A", false]];
  const after = [...before, ["s1", "90-710", "90-710 A", false]];
  const loads = (rows) => sectionGroupLoads(TWO.sections, rows);
  const refused = V.saveSeats(loads(before), loads(after), TWO.sections);
  assert.equal(refused.ok, false);
  assert.deepEqual(refused.reasons.map((r) => [r.code, r.keys, r.pushed.key, r.pushed.load, r.pushed.capacity]), [["over_max", ["90-710 A"], "90-710 A", 2, 1]]);
  assert.deepEqual(refused.notes, []);
  const confirmed = V.saveSeats(loads(before), loads(after), TWO.sections, new Set(["90-710 A"]));
  assert.equal(confirmed.ok, true);
  assert.deepEqual(V.noteCodesOf(confirmed), ["over_max"]);
  // confirming another section's key confirms nothing here
  assert.equal(V.saveSeats(loads(before), loads(after), TWO.sections, new Set(["90-710 B"])).ok, false);
  // a section already over before the save, and no fuller after it, is not this save's doing
  assert.equal(V.saveSeats(loads(after), loads(after), TWO.sections).ok, true);
});

test("checkSave reads both halves: a clash is never confirmed away, a seat is", () => {
  const before = [["s1", "90-720", "90-720 A", false], ["s2", "90-710", "90-710 A", false]];
  const after = [...before, ["s1", "90-710", "90-710 A", false]];
  assert.deepEqual(V.codesOf(V.checkSave(TWO, before, after)), ["clash_mon_thu", "over_max"]);
  const confirmed = V.checkSave(TWO, before, after, { confirmed: new Set(["90-710 A"]) });
  assert.deepEqual([V.codesOf(confirmed), V.noteCodesOf(confirmed), confirmed.ok], [["clash_mon_thu"], ["over_max"], false]);
  const clean = V.checkSave(TWO, before, [...before, ["s1", "90-710", "90-710 B", false]]);
  assert.deepEqual([clean.ok, clean.reasons, clean.notes], [true, [], []]);
});

// --- 2026-11-09: a confirmation waives a section's max, never a room's seats; Master locks and exemptions ------------

const PY_CONFIRMED = PY.replace("policy=validator.staff_policy()", "policy=validator.staff_policy(confirm_over=True)");
/** [name, sections, placement [student, key], codes once the person confirmed the section's key] */
const CONFIRMED = [
  ["past the max, inside the room's seats: saved once confirmed", [S("90-710", "A", MW9, { capacity: 4, maxEnrollment: 4, enrolled: 4, room: "HBH 1002", roomCapacity: 9 })], ["s1", "90-710 A"], []],
  ["past the room's seats: never by the section's key", [S("90-710", "A", MW9, { capacity: 4, maxEnrollment: 4, enrolled: 9, room: "HBH 1002", roomCapacity: 9 })], ["s1", "90-710 A"], ["over_room"]],
  ["alone in a room smaller than its typed max: refused at the room", [S("95-796", "D1", MW9, { mini: "1", capacity: 40, maxEnrollment: 44, enrolled: 40, room: "HBH 1206", roomCapacity: 40 })], ["s1", "95-796 D1"], ["over_room"]],
  ["a shared room full at that moment: refused", [S("90-710", "A", MW9, { capacity: 30, maxEnrollment: 30, enrolled: 25, room: "HBH 1206", roomCapacity: 30 }), S("90-720", "A", [M("MW", 570, 700)], { capacity: 30, maxEnrollment: 30, enrolled: 5, room: "HBH 1206", roomCapacity: 30 })], ["s1", "90-720 A"], ["over_room"]],
  ["mini 1 full, mini 2 past its max in the same room: saved once confirmed", [S("90-710", "A", MW9, { mini: "1", capacity: 30, maxEnrollment: 30, enrolled: 30, room: "HBH 1206", roomCapacity: 30 }), S("90-720", "A", MW9, { mini: "2", capacity: 20, maxEnrollment: 20, enrolled: 20, room: "HBH 1206", roomCapacity: 30 })], ["s1", "90-720 A"], []],
  ["a room whose seats nobody knows: the sum of the maxes, confirmable", [S("90-710", "A", MW9, { capacity: 3, maxEnrollment: 3, enrolled: 3, room: "HBH 9999" }), S("90-720", "A", MW9, { capacity: 3, maxEnrollment: 3, enrolled: 3, room: "HBH 9999" })], ["s1", "90-710 A"], []],
];

test("a confirmation waives the max, never the room: saveSeats and the engine's validator give the same codes", () => {
  const engine = run(PY_CONFIRMED, CONFIRMED.map(([, sections, placement]) => [sections.map(py), [], placement]));
  CONFIRMED.forEach(([name, sections, [aid, key], codes], i) => {
    const after = [[aid, key.split(" ")[0], key, false]];
    const v = V.saveSeats(sectionGroupLoads(sections, []), sectionGroupLoads(sections, after), sections, new Set([key]));
    assert.deepEqual(V.codesOf(v), codes, `save gate, ${name}`);
    assert.deepEqual(engine[i][0], codes, `engine, ${name}`);
    if (!codes.length) assert.deepEqual(V.noteCodesOf(v), ["over_max"], `${name}: the confirmed max is a note`);
  });
});

// --- 2026-11-19 (build plan 8.2): a room confirm is its own key, off by default, in both languages --------------------
// 2026-11-20 (re-pinned once): the key was the room's bare label. It is the label WITH the numbers the person was shown
// ("HBH 1002 · 90-710 A 10/9", validator.ts roomPushKey: Mark final's spelling), so a confirm stands for that amount
// only. A person's own save now passes it (store.ts, edits.ts); Python's twin is staff_policy(confirm_room=True),
// which the move op passes for a confirmed move.
test("a room confirm is its own key, the label with the numbers shown: off by default, a note once the room is named, on both sides", () => {
  const ROOM_ROWS = CONFIRMED.filter(([, , , codes]) => codes.includes("over_room"));
  const LABELS = ["HBH 1002 · 90-710 A", "HBH 1206 · 95-796 D1", "HBH 1206 · 90-710 A + 90-720 A"];
  const KEYS = ["HBH 1002 · 90-710 A 10/9", "HBH 1206 · 95-796 D1 41/40", "HBH 1206 · 90-710 A + 90-720 A 31/30"];
  assert.equal(ROOM_ROWS.length, 3);
  const both = PY.replace("policy=validator.staff_policy()", "policy=validator.staff_policy(confirm_over=True, confirm_room=True)");
  const engine = run(both, ROOM_ROWS.map(([, sections, placement]) => [sections.map(py), [], placement]));
  ROOM_ROWS.forEach(([name, sections, [aid, key]], i) => {
    const [was, now] = [sectionGroupLoads(sections, []), sectionGroupLoads(sections, [[aid, key.split(" ")[0], key, false]])];
    const pushes = V.roomPushes(was, now, sections);
    assert.deepEqual(pushes.map((r) => r.label), [LABELS[i]], `${name}: the room's label`);
    assert.deepEqual(pushes.map(V.roomPushKey), [KEYS[i]], `${name}: the key is the label and the numbers after the save`);
    assert.equal(V.roomPushKey(pushes[0]), roomAcceptKey({ key: pushes[0].label, load: pushes[0].load, capacity: pushes[0].seats }), "Mark final's spelling");
    // off by default: the room is a reason whatever the section-max keys hold (as before this change)
    assert.deepEqual(V.codesOf(V.saveSeats(was, now, sections, new Set([key]))), ["over_room"], name);
    // named with its numbers: a note, with the room and no `pushed`
    const v = V.saveSeats(was, now, sections, new Set([key]), new Set([KEYS[i]]));
    assert.deepEqual([V.codesOf(v), V.noteCodesOf(v), v.ok], [[], ["over_room"], true], `save gate, ${name}`);
    assert.deepEqual(v.notes.map((r) => [r.room.label, r.pushed]), [[LABELS[i], undefined]], name);
    assert.deepEqual(engine[i], [[], ["over_room"]], `engine, ${name}`);
    // the bare label (no amount shown), other numbers and another room's key confirm nothing
    const stale = KEYS[i].replace(/(\d+)\/(\d+)$/, (_, a, b) => `${Number(a) - 1}/${b}`);
    for (const wrong of [LABELS[i], stale, KEYS[(i + 1) % 3], `${LABELS[i]} `]) {
      assert.deepEqual(V.codesOf(V.saveSeats(was, now, sections, new Set([key]), new Set([wrong]))), ["over_room"], `${name}: ${wrong} confirms nothing`);
    }
    // the room's key in the section-max field confirms nothing; nor does a member's section key in the room field
    assert.deepEqual(V.codesOf(V.saveSeats(was, now, sections, new Set([key, LABELS[i], KEYS[i]]))), ["over_room"], `${name}: never by confirmOverCapacity`);
    assert.deepEqual(V.codesOf(V.saveSeats(was, now, sections, new Set([key]), new Set([key, ...sections.map((s) => `${s.course} ${s.section}`)]))), ["over_room"], `${name}: never by a section key`);
    // a section inside the confirmed room that is past its own max too is named by the room's note alone
    const roomOnly = V.saveSeats(was, now, sections, new Set(), new Set([KEYS[i]]));
    assert.deepEqual([V.codesOf(roomOnly), V.noteCodesOf(roomOnly)], [[], ["over_room"]], `${name}: one seat code, as in Python`);
    // Review's move panel works the same push out before the save (movePushes), so its key is the server's
    assert.deepEqual(V.movePushes({ sections }, [], aid, key.split(" ")[0], key).map(V.roomPushKey), [KEYS[i]], `${name}: the panel's key`);
  });
  // a room confirm never waives a section max: past the max, inside the room's seats
  const [, maxSections, [aid, key]] = CONFIRMED[0];
  const roomOnlyPy = PY.replace("policy=validator.staff_policy()", "policy=validator.staff_policy(confirm_room=True)");
  assert.deepEqual(run(roomOnlyPy, [[maxSections.map(py), [], [aid, key]]]), [[["over_max"], []]]);
  const after = [[aid, key.split(" ")[0], key, false]];
  const tsMax = V.saveSeats(sectionGroupLoads(maxSections, []), sectionGroupLoads(maxSections, after), maxSections, new Set(), new Set(["HBH 1002 · 90-710 A", "HBH 1002 · 90-710 A 5/9", "HBH 1002 · 90-710 A 5/4", key]));
  assert.deepEqual([V.codesOf(tsMax), V.noteCodesOf(tsMax)], [["over_max"], []]);
  // Python off by default too, and the section-max confirm alone never sets it
  const flags = run("import json\nfrom scheduler import validator as v\nprint(json.dumps([v.staff_policy().allow_over_room, v.staff_policy(confirm_over=True).allow_over_room, v.staff_policy(confirm_room=True).allow_over_room, v.STRICT.allow_over_room]))");
  assert.deepEqual(flags, [false, false, true, false]);
  // checkSave hands the room keys on
  const [, sections, [a2, k2]] = ROOM_ROWS[0];
  const rows = [[a2, k2.split(" ")[0], k2, false]];
  assert.deepEqual(V.codesOf(V.checkSave({ sections }, [], rows)), ["over_room"]);
  assert.deepEqual(V.codesOf(V.checkSave({ sections }, [], rows, { confirmedRooms: new Set([LABELS[0]]) })), ["over_room"], "the bare label");
  const viaCheckSave = V.checkSave({ sections }, [], rows, { confirmedRooms: new Set([KEYS[0]]) });
  assert.deepEqual([viaCheckSave.ok, V.noteCodesOf(viaCheckSave)], [true, ["over_room"]]);
});

// 2026-11-20 (re-pinned once): no save read the room confirm before; this pins exactly where one is read now, and that
// a single checked change (roomsHard) reads none.
test("store.ts and edits.ts read `pushed` from over_max reasons only, and the room confirm only on a person's own save", async () => {
  const { readFileSync } = await import("node:fs");
  const store = readFileSync(new URL("./store.ts", import.meta.url), "utf8");
  assert.match(store, /const unconfirmed = \(seats\?\.reasons \?\? \[\]\)\.filter\(\(r\) => r\.code === OVER_MAX\)\.map\(\(r\) => r\.pushed!\);/);
  assert.match(store, /const pushed = \(seats\?\.notes \?\? \[\]\)\.filter\(\(r\) => r\.code === OVER_MAX\)\.map\(\(r\) => r\.pushed!\);/);
  const edits = readFileSync(new URL("./edits.ts", import.meta.url), "utf8");
  assert.match(edits, /const unconfirmed = seats\.reasons\.filter\(\(r\) => r\.code === OVER_MAX\)\.map\(\(r\) => r\.pushed!\);/);
  for (const src of [store, edits]) assert.equal(src.match(/\.map\(\(r\) => r\.pushed!\)/g).length, src.match(/\.filter\(\(r\) => r\.code === OVER_MAX\)\.map\(\(r\) => r\.pushed!\)/g).length, "no unfiltered read");
  // the store reads the room confirm in three places: Mark final, Restore run, and a version save that is not a
  // single checked change. Each is read before its transaction, as a const
  assert.equal(store.match(/confirmedRoomsOf\(/g).length, 3);
  assert.match(store, /const confirmedRooms = finalize \? confirmedRoomsOf\(body\.confirmOverRoom\) : new Set<string>\(\);/);
  assert.match(store, /const confirmedRooms = confirmedRoomsOf\(body\.confirmOverRoom\);\n\n  return adminDb\(\)\.runTransaction/, "restoreRun, before its transaction");
  assert.match(store, /const confirmedRooms: ReadonlySet<string> = opts\.roomsHard \? new Set<string>\(\) : confirmedRoomsOf\(body\.confirmOverRoom\);/, "createVersion: a single checked change confirms nothing");
  assert.equal(store.match(/saveSeats\([^;]*confirmedRooms\)/g).length, 1, "one save gate passes it");
  // a re-import and a build never read it: their gates call the hard refusal only
  assert.equal(store.match(/overRoomMessage\(rooms, "re-import"\), "over_room"\)/g).length, 1);
  assert.equal(store.match(/overRoomMessage\(rooms, "build"\), "over_room"\)/g).length, 1);
  assert.doesNotMatch(store, /roomQuestion\([^)]*"(re-import|build)"/);
  // edits.ts: the Ask undo of a plan reads it (twice: the route's body, then the check), and a single checked change
  // and a revert are marked hard
  assert.equal(edits.match(/confirmedRoomsOf\(/g).length, 2);
  assert.match(edits, /const confirmedRooms = confirmedRoomsOf\(opts\.confirmOverRoom\);/);
  assert.match(edits, /const actOpts = \(opts: VersionOpts\): VersionOpts => \(\{\n  masterLocksByAct: true,\n  roomsHard: true,/);
  assert.match(edits, /const revertOpts: VersionOpts = \{ \.\.\.opts, roomsHard: true, /);
  assert.equal(edits.match(/roomsHard: true/g).length, 2);
});

test("saveSeats names the room, its sections at that moment and the numbers; only what the save adds counts", () => {
  // the prod shape: HBH 1206, 95-796 D1 (mini 1, max 44, 42 in it) and 95-896 A (full term, max 45, 54) at MW 9:30
  const MW930 = [M("MW", 570, 650)];
  const room = { room: "HBH 1206", roomCapacity: 60 };
  const secs = [
    S("95-796", "D1", MW930, { mini: "1", capacity: 44, maxEnrollment: 44, enrolled: 42, ...room }),
    S("95-896", "A", MW930, { capacity: 45, maxEnrollment: 45, enrolled: 54, ...room }),
    S("95-896", "B", [M("TR", 570, 650)], { capacity: 45, maxEnrollment: 45, enrolled: 10, room: "HBH 1002", roomCapacity: 63 }),
  ];
  const loads = (rows) => sectionGroupLoads(secs, rows);
  // already 96 / 60 from the Master sheet's rows: a save elsewhere is not refused for it
  const elsewhere = [["s1", "95-896", "95-896 B", false]];
  assert.equal(V.saveSeats(loads([]), loads(elsewhere), secs).ok, true);
  // a save that adds one to the room is, whatever section is confirmed, with the room named
  const into = [["s1", "95-896", "95-896 A", false]];
  const v = V.saveSeats(loads([]), loads(into), secs, new Set(["95-896 A", "95-796 D1"]));
  assert.deepEqual(v.reasons.map((r) => [r.code, r.keys, r.detail]), [["over_room", ["95-796 D1", "95-896 A"], "HBH 1206 · 95-796 D1 + 95-896 A, 97 / 60 seats (96 before)"]]);
  assert.equal(
    V.overRoomMessage(v.reasons.map((r) => r.room)),
    "This change would put more students in a room than it has seats at the same moment: HBH 1206 · 95-796 D1 + 95-896 A, 97 / 60 seats (96 before). Pick another section, or ask the office for a larger room.",
  );
  // 2026-11-20: a person's own save is asked instead, in a sentence that names the room, its numbers and who meets there
  const rooms = v.reasons.map((r) => r.room);
  assert.equal(V.overRoomQuestion(rooms), "HBH 1206 would have 97 students at the same moment and it has 60 seats, 37 over (95-796 D1 and 95-896 A meet there together). Save anyway?");
  assert.equal(V.overRoomQuestion(rooms, "undo").slice(-12), "Undo anyway?");
  assert.equal(V.overRoomQuestion(rooms, "restore").slice(-15), "Restore anyway?");
  const seven = Array.from({ length: 7 }, (_, i) => ({ ...rooms[0], room: `R${i}` }));
  assert.match(V.overRoomQuestion(seven), /^R0 would have .* R4 would have [^.]*\. And 2 more\. Save anyway\?$/);
  assert.doesNotMatch(V.overRoomQuestion(seven), /R5/);
  assert.equal(V.roomPushKey(rooms[0]), "HBH 1206 · 95-796 D1 + 95-896 A 97/60");
  assert.equal(V.overRoomMessage(rooms, "build").slice(-83), "The build never adds a student to a room that is at or past its seats. Build again.");
  // a move out of the room, or a swap inside it, adds nobody to it
  assert.equal(V.saveSeats(loads(into), loads(elsewhere), secs).ok, true);
  assert.deepEqual(V.roomPushes(loads(into), loads(into), secs), []);
});

test("checkPlacement and the engine refuse an exempt course alike; a move within the course is not new", () => {
  const sections = [S("90-710", "A", MW9, { capacity: 5 }), S("90-710", "B", TR9, { capacity: 5 }), S("90-720", "A", TR9, { capacity: 5 })];
  const code = PY.replace('"exemptions": {}', '"exemptions": {"s1": ["90-710"]}');
  const cases = [[[], ["s1", "90-710 A"], ["exempt"]], [[], ["s1", "90-720 A"], []], [[["s1", "90-710", "90-710 A", false]], ["s1", "90-710 B"], []]];
  const engine = run(code, cases.map(([rows, placement]) => [sections.map(py), rows, placement]));
  cases.forEach(([rows, [aid, key], codes], i) => {
    const v = V.checkPlacement({ sections, exemptions: { s1: ["90-710"] } }, rows, aid, key);
    assert.deepEqual(V.codesOf(v), codes, key);
    assert.deepEqual(engine[i][0], codes, `engine, ${key}`);
  });
  const ex = V.checkPlacement({ sections, exemptions: { s1: ["90-710"] } }, [], "s1", "90-710 A").reasons[0];
  assert.equal(ex.detail, "s1 is exempt from 90-710 this term, so it can't be placed there. Remove the exemption on Upload first.");
  // a Master sheet EXEMPT mark blocks the same way (final-check.exemptCourses)
  assert.deepEqual(V.codesOf(V.checkPlacement({ sections, exemptions: {}, placements: { s1: { "course_90-710": "EXEMPT" } } }, [], "s1", "90-710 A")), ["exempt"]);
});

test("saveExempt: only the pairs a save adds; saveMasterLocks: a Master placement moved, dropped or unlocked asks by pair", () => {
  const ds = { exemptions: { s1: ["90-710"] } };
  const base = [["s1", "90-710", "90-710 A", true]]; // already there (a Master row): never this save's doing
  assert.deepEqual(V.saveExempt(ds, base, base), []);
  assert.deepEqual(V.saveExempt(ds, base, [["s1", "90-710", "90-710 B", true]]), []);
  assert.deepEqual(V.saveExempt(ds, [], base).map((r) => [r.code, r.andrewId, r.course]), [["exempt", "s1", "90-710"]]);
  const master = new Map([["s1|90-710", "90-710 A"], ["s2|90-710", "90-710 A"]]);
  const before = [["s1", "90-710", "90-710 A", true], ["s2", "90-710", "90-710 A", true], ["s3", "90-710", "90-710 A", true]];
  assert.equal(V.saveMasterLocks(before, before, master).ok, true);
  const after = [["s1", "90-710", "90-710 B", true], ["s2", "90-710", "90-710 A", false], ["s3", "90-710", "90-710 B", true]];
  const v = V.saveMasterLocks(before, after, master);
  assert.deepEqual(v.reasons.map((r) => [r.code, V.pairKey(r.andrewId, r.course), r.detail]), [
    ["locked", "s1|90-710", "s1 90-710: 90-710 A → 90-710 B"],
    ["locked", "s2|90-710", "s2 90-710: 90-710 A → 90-710 A, unlocked"],
  ]);
  assert.equal(V.masterLockMessage(v.reasons), "These placements came from the Master sheet: s1 90-710: 90-710 A → 90-710 B; s2 90-710: 90-710 A → 90-710 A, unlocked. Move them anyway?");
  const dropped = V.saveMasterLocks(before, before.slice(1), master, new Set(["s1|90-710"]));
  assert.deepEqual([dropped.ok, dropped.notes.map((r) => r.detail)], [true, ["s1 90-710: 90-710 A → no section"]]);
});

// --- 2026-11-20: a person's move past a room's seats, the engine's move op and the save gate in step -----------------
// One hand move is checked twice: by the Python op (apply_move) and then by the server's save gate. Both stop without
// the room's own confirmation, neither takes the section-max confirmation for it, and both let it through with the
// room confirmed. The rows the op answers are the rows the gate then reads, and the key the gate wants is the one
// Review's move panel works out before the save (movePushes).
test("a move past a room's seats: the Python move op and the save gate ask alike and pass alike", () => {
  const MOVE = `
import json, sys
from scheduler.webapi import dispatch, PayloadError
out = []
for body in json.load(sys.stdin):
    try:
        res = dispatch(body)
        out.append({"ok": True, "assignments": res["assignments"]})
    except PayloadError as e:
        out.append({"ok": False, "error": str(e)})
print(json.dumps(out))
`;
  const programs = [{ name: "P", core_courses: ["90-710"], core_unit_target: 12, elective_units: 0, advisor_emails: "", director_emails: "" }];
  const students = [{ andrew_id: "s1", program: "P" }];
  /** [name, sections, the room's key the gate asks for] */
  const ROOMS = [
    ["alone in a full room", [S("90-710", "A", MW9, { capacity: 4, maxEnrollment: 4, enrolled: 4, room: "HBH 1002", roomCapacity: 4 }), S("90-710", "B", TR9, { capacity: 5 })], "HBH 1002 · 90-710 A 5/4"],
    ["a shared room full at that moment", [S("90-710", "A", MW9, { capacity: 30, maxEnrollment: 30, enrolled: 5, room: "HBH 1206", roomCapacity: 30 }), S("90-720", "A", [M("MW", 570, 700)], { capacity: 30, maxEnrollment: 30, enrolled: 25, room: "HBH 1206", roomCapacity: 30 }), S("90-710", "B", TR9, { capacity: 5 })], "HBH 1206 · 90-710 A + 90-720 A 31/30"],
  ];
  const before = [["s1", "90-710", "90-710 B", false]];
  const body = (sections, extra) => ({ op: "apply_move", dataset: { v: 1, sections: sections.map(py), students, programs, exemptions: {} }, assignments: before, unplaced: [], settings: {}, andrew_id: "s1", course: "90-710", to: "90-710 A", lock: true, ...extra });
  const flags = [{}, { confirm_over_capacity: true }, { confirm_over_room: true }, { confirm_over_capacity: true, confirm_over_room: true }];
  const engine = run(MOVE, ROOMS.flatMap(([, sections]) => flags.map((f) => body(sections, f))));
  ROOMS.forEach(([name, sections, key], i) => {
    const [none, maxOnly, roomOnly, both] = engine.slice(i * flags.length, (i + 1) * flags.length);
    // Python: the section-max flag never answers for the room; the room's own flag does
    for (const r of [none, maxOnly]) {
      assert.equal(r.ok, false, name);
      assert.match(r.error, /^90-710 A has no seat left in its room \(.*\)\. Confirm that you want to go past the room's seats\.$/, name);
    }
    assert.equal(roomOnly.ok && both.ok, true, name);
    const after = roomOnly.assignments;
    assert.deepEqual(after, [["s1", "90-710", "90-710 A", true]], `${name}: the op's rows, locked`);
    // TypeScript, on the rows the op answered: the same, with the room named by its label and numbers
    const [was, now] = [sectionGroupLoads(sections, before), sectionGroupLoads(sections, after)];
    assert.deepEqual(V.movePushes({ sections }, before, "s1", "90-710", "90-710 A").map(V.roomPushKey), [key], `${name}: the panel's key`);
    assert.deepEqual(V.codesOf(V.saveSeats(was, now, sections)), ["over_room"], `${name}: asked with nothing confirmed`);
    assert.deepEqual(V.codesOf(V.saveSeats(was, now, sections, new Set(["90-710 A", "90-720 A", key]))), ["over_room"], `${name}: never by the section-max keys`);
    const yes = V.saveSeats(was, now, sections, new Set(), new Set([key]));
    assert.deepEqual([yes.ok, V.noteCodesOf(yes), yes.notes.map((r) => V.roomPushKey(r.room))], [true, ["over_room"], [key]], `${name}: saved with the room's key, kept as a note`);
  });
});

// --- one of, never two (2026-11-20, the build plan 3.6): second_alternative in both validators ------------------------

const STATS = ["90-707", "90-711", "90-777"];
const SET_SECTIONS = [S("90-707", "A", MW9), S("90-711", "A", TR9), S("90-711", "B", [M("MW", 900, 980)]), S("90-777", "A1", F9)];
/** [name, program's core courses, s1's Master marks (course -> value), rows, [student, key], blocking codes] */
const SET_CASES = [
  ["a held alternative", STATS, {}, [["s1", "90-711", "90-711 A", false]], ["s1", "90-707 A"], ["second_alternative"]],
  ["a move within the held course", STATS, {}, [["s1", "90-711", "90-711 A", false]], ["s1", "90-711 B"], []],
  ["nothing held yet", STATS, {}, [], ["s1", "90-707 A"], []],
  ["a set that does not apply (one listed member, no cross mark)", ["90-777"], { "90-711": "90-711" }, [["s1", "90-711", "90-711 A", false]], ["s1", "90-777 A1"], []],
  ["the MS-DA cross mark (the sheet answer)", ["90-777"], { "90-777": "90-711" }, [["s1", "90-711", "90-711 A", false]], ["s1", "90-777 A1"], ["second_alternative"]],
  ["the MS-DA cross mark (the map answer)", ["90-777"], { "90-711": "90-777" }, [["s1", "90-777", "90-777 A1", false]], ["s1", "90-711 A"], ["second_alternative"]],
];
const setDs = (cores, marks) => ({
  sections: SET_SECTIONS,
  students: [{ andrewId: "s1", program: "P" }, { andrewId: "s2", program: "P" }],
  programs: [{ name: "P", coreCourses: cores, coreUnitTarget: 12, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
  exemptions: {},
  placements: Object.keys(marks).length ? { s1: Object.fromEntries(Object.entries(marks).map(([c, v]) => [`course_${c}`, v])) } : {},
  placementGroups: [{ id: "stats", courses: STATS, programs: [] }],
});
const setPy = (cores, marks) => {
  const d = setDs(cores, marks);
  return {
    v: 1, records_max: true, sections: d.sections.map(py), exemptions: {}, placements: d.placements,
    students: d.students.map((s) => ({ andrew_id: s.andrewId, program: s.program, name: "" })),
    programs: d.programs.map((p) => ({ name: p.name, core_courses: p.coreCourses, core_unit_target: 12, elective_units: 0, advisor_emails: "", director_emails: "" })),
    placement_groups: [{ id: "stats", courses: STATS, programs: [] }],
  };
};
const SET_PY = `import json, sys
from scheduler import validator
from scheduler.webapi import dataset_from_json, schedule_from_json
out = []
for d, rows, (aid, key) in json.load(sys.stdin):
    ds = dataset_from_json(d)
    sch, _ = schedule_from_json(rows, [], ds)
    v = validator.check_placement(ds, sch, aid, key, policy=validator.staff_policy(True, True))
    out.append([list(v.codes), [r.detail for r in v.reasons if r.code == validator.SECOND_ALTERNATIVE],
                [[a, list(c), list(k)] for a, c, k in validator.second_alternative_pairs(ds, sch)]])
print(json.dumps(out))`;

test("second_alternative: the same verdict and the same sentence in both validators, on every set case", () => {
  const engine = run(SET_PY, SET_CASES.map(([, cores, marks, rows, placement]) => [setPy(cores, marks), rows, placement]));
  SET_CASES.forEach(([name, cores, marks, rows, [aid, key], codes], i) => {
    const v = V.checkPlacement(setDs(cores, marks), rows, aid, key);
    assert.deepEqual(V.codesOf(v), codes, name);
    assert.deepEqual(engine[i][0], codes, `engine, ${name}`);
    assert.deepEqual(v.reasons.filter((r) => r.code === V.SECOND_ALTERNATIVE).map((r) => r.detail), engine[i][1], `${name} (the sentence)`);
  });
  const [first] = V.checkPlacement(setDs(STATS, {}), SET_CASES[0][3], "s1", "90-707 A").reasons;
  assert.equal(first.detail, "s1 already takes 90-711 (90-711 A). 90-707, 90-711 and 90-777 are one requirement, so a student takes one of them, not two. To switch, drop 90-711 and add 90-707 in one change.");
  assert.deepEqual(first.keys, ["90-707 A", "90-711 A"]);
  // a dataset with no programs (the older save-gate callers) reads no set
  assert.deepEqual(V.codesOf(V.checkPlacement({ sections: SET_SECTIONS }, SET_CASES[0][3], "s1", "90-707 A")), []);
});

test("saveSecondAlternative counts only the pairs a save adds; secondAlternativePairs equals the Python list", () => {
  const ds = setDs(STATS, {});
  const held = [["s1", "90-711", "90-711 A", false]];
  const both = [...held, ["s1", "90-707", "90-707 A", false]];
  const r = V.saveSecondAlternative(ds, held, both);
  assert.deepEqual(r.map((x) => [x.code, x.andrewId, x.course, x.keys]), [["second_alternative", "s1", "90-707", ["90-707 A", "90-711 A"]]]);
  assert.deepEqual(V.saveSecondAlternative(ds, both, both), [], "already in both before the save: not this save's doing");
  assert.deepEqual(V.saveSecondAlternative(ds, held, [["s1", "90-707", "90-707 A", false]]), [], "a switch adds nothing");
  const three = [...both, ["s1", "90-777", "90-777 A1", false]];
  assert.equal(V.saveSecondAlternative(ds, held, three).length, 1, "each (student, set) once");
  const rows = [...three, ["s2", "90-711", "90-711 B", false]];
  const ts = V.secondAlternativePairs(ds, rows);
  assert.deepEqual(ts, [{ andrewId: "s1", courses: STATS, keys: ["90-707 A", "90-711 A", "90-777 A1"], key: "s1|90-707+90-711+90-777" }]);
  const [[, , pyPairs]] = run(SET_PY, [[setPy(STATS, {}), rows, ["s2", "90-707 A"]]]);
  assert.deepEqual(ts.map((p) => [p.andrewId, p.courses, p.keys]), pyPairs);
  assert.equal(V.secondAlternativeFinalQuestion(ts), "1 student is in two courses of one requirement: s1 (90-707 A, 90-711 A and 90-777 A1). A student should take one of them. You can fix this in Review, or mark final anyway.");
});
