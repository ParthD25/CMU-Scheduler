// node --test src/lib/over-max.test.mjs — one rule for "over the max": enrolled + placed, sections sharing a room and
// time counted together against the shared max (round 9, QA D1: the sum of their maxes), placeholder rooms never
// shared, no max never over, only an overage above 0 listed (QA D2), one formatter (overMaxText). Issue #114: over is
// the side that binds, the section's own max or the pool (the gates' seatSide), so 90-703 A2 at 7 / 5 is over even
// while its room is under its pooled limit. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { overMaxSections, sectionGroupLoads, sharedRoomGroups, overMaxLine, overMaxText, isPlaceholderRoom, sharedMaxOf, SHARED_MAX_MIN } = await import("./over-max.ts");

const mw = [{ days: "MW", start: 570, end: 650 }];
const sections = [
  { course: "95-703", section: "A", capacity: 2, enrolled: 1, room: "HBH 1004", mini: "F", meetings: mw },
  { course: "95-703", section: "B", capacity: 5, enrolled: 0, room: "HBH 1005", mini: "F", meetings: mw },
  { course: "90-403", section: "A2", capacity: 5, enrolled: 2, room: "HBH 2003", mini: "F", meetings: mw },
  { course: "90-703", section: "A2", capacity: 5, enrolled: 7, room: "hbh 2003 ", mini: "F", meetings: mw },
  { course: "94-700", section: "A1", capacity: 0, enrolled: 50, room: "TBA", mini: "1", meetings: mw },
  { course: "94-700", section: "B1", capacity: 3, enrolled: 3, room: "TBA", mini: "1", meetings: mw },
];
const row = (id, course, key) => [id, course, key, false];

test("load is enrolled plus placed; a section with no max is never over", () => {
  const over = overMaxSections(sections, [row("zzstu001", "95-703", "95-703 A"), row("zzstu002", "95-703", "95-703 A")]);
  // issue #114: 90-703 A2 holds 7 against its own max of 5 (its room, 9 / 10, has seats): over on its own side
  assert.deepEqual(over.map((s) => [s.key, s.load, s.groupLoad, s.capacity]), [["90-703 A2", 7, 9, 5], ["95-703 A", 3, 3, 2]]);
  assert.ok(!overMaxSections(sections, Array.from({ length: 9 }, (_, i) => row(`zzstu00${i}`, "94-700", "94-700 A1"))).some((s) => s.key === "94-700 A1"));
});

test("sections in the same room at the same time are one class: their loads add up against the shared max", () => {
  assert.deepEqual([...sharedRoomGroups(sections).entries()], [["90-403 A2", ["90-703 A2"]], ["90-703 A2", ["90-403 A2"]]]);
  const loads = sectionGroupLoads(sections, [row("zzstu001", "90-403", "90-403 A2"), row("zzstu002", "90-403", "90-403 A2")]);
  // round 9 (QA D1): the shared max is 5 + 5, not this section's 5
  assert.deepEqual(loads.get("90-403 A2"), { key: "90-403 A2", load: 4, groupLoad: 11, capacity: 5, sharedMax: 10, overBy: 1, checkData: false, sharedWith: ["90-703 A2"], room: "HBH 2003", roomSeats: 0, ownMax: 5, ownOverBy: 0, roomEvents: [] }); // ownMax: the limit, no typed max on file (PR #131 review, Codex)
  assert.deepEqual(loads.get("95-703 A"), { key: "95-703 A", load: 1, groupLoad: 1, capacity: 2, sharedMax: 2, overBy: 0, checkData: false, sharedWith: [], room: "", roomSeats: 0, ownMax: 2, ownOverBy: 0, roomEvents: [] });
  const over = overMaxSections(sections, [row("zzstu001", "90-403", "90-403 A2"), row("zzstu002", "90-403", "90-403 A2")]);
  assert.deepEqual(over.map((s) => s.key), ["90-403 A2", "90-703 A2"]);
});

test("a placeholder room is no room: TBA sections never share a max; an unknown room never groups", () => {
  assert.ok(isPlaceholderRoom("TBA") && isPlaceholderRoom("CMU REMOTE") && isPlaceholderRoom("") && isPlaceholderRoom(undefined));
  assert.ok(!isPlaceholderRoom("HBH 1004"));
  const over = overMaxSections(sections, [row("zzstu001", "94-700", "94-700 B1")]);
  assert.deepEqual(over.map((s) => [s.key, s.groupLoad, s.sharedWith]), [["90-703 A2", 9, ["90-403 A2"]], ["94-700 B1", 4, []]]);
});

test("the one-line summary names the figure's events: the sections past their own max, the rooms past their seats", () => {
  assert.equal(overMaxLine([]), "No section is over its max and no room is over its seats.");
  const placed = [row("zzstu001", "90-403", "90-403 A2"), row("zzstu002", "90-403", "90-403 A2"), row("zzstu003", "95-703", "95-703 A"), row("zzstu004", "95-703", "95-703 A")];
  // issue #114: 90-703 A2 is 2 over its own max (7 / 5) and 1 over its pool (11 / 10); its room-mate 90-403 A2 (4 / 5
  // alone) has no seat (the pool binds: overMaxSections lists it) but, Builder's decision 4 (2026-11-05), is no event
  // of its own: the room (seats unknown) is over only through 90-703 A2's own overage
  assert.deepEqual(overMaxSections(sections, placed).map((s) => s.key), ["90-403 A2", "90-703 A2", "95-703 A"]);
  const over = overMaxFigure(sections, placed).over;
  assert.equal(overMaxLine(over), "2 sections over the max: 90-703 A2 (7 / 5, +2 over), 95-703 A (3 / 2, +1 over)");
  assert.match(overMaxLine(over, 1), / and 1 more$/);
});

// ---------- round 9 (QA D1, D2): the shared max ----------
const room = (i) => ({ room: `HBH ${1001 + i}`, mini: "F", meetings: [{ days: "TR", start: 480 + 60 * i, end: 530 + 60 * i }] });
/** QA's four cross-listed pairs as synthetic data: [section, its max, seats taken] with a made-up partner each. */
const qaPairs = [
  [["94-431", "B2", 2, 0], ["94-834", "B2", 31, 33]], // QA saw "33 / 2 … Over by 31"
  [["95-443", "A", 5, 3], ["95-843", "A", 35, 32]], // "35 / 5, Over by 30"
  [["94-431", "C2", 2, 0], ["94-834", "C2", 25, 27]], // "27 / 2, Over by 25"
  [["94-423", "A", 3, 1], ["94-823", "A", 20, 21]], // "22 / 3, Over by 19"
].flatMap((pair, i) => pair.map(([course, section, capacity, enrolled]) => ({ course, section, capacity, enrolled, ...room(i) })));

test("D1: QA's four pairs are held against the sum of their maxes; none of QA's sections is over, 94-431 B2 reads 33 / 33", () => {
  const loads = sectionGroupLoads(qaPairs, []);
  const got = (k) => { const s = loads.get(k); return [s.groupLoad, s.capacity, s.sharedMax, s.overBy, s.checkData]; };
  assert.deepEqual(got("94-431 B2"), [33, 2, 33, 0, false]);
  // issue #114: the made-up partner holds 33 against its own max of 31: over by 2 on its own side (the pool, 33 / 33, is
  // only at its limit); before #114 the report read the pool alone and called it 0
  assert.deepEqual(got("94-834 B2"), [33, 31, 33, 2, false]);
  assert.deepEqual(got("95-443 A"), [35, 5, 40, 0, false]);
  assert.deepEqual(got("94-431 C2"), [27, 2, 27, 0, false]);
  assert.deepEqual(got("94-423 A"), [22, 3, 23, 0, false]);
  const qa = ["94-431 B2", "95-443 A", "94-431 C2", "94-423 A"];
  assert.ok(!overMaxSections(qaPairs, []).some((s) => qa.includes(s.key)), "QA's sections are not over");
  // the partners over their own max are written with their own numbers, no "shared with" (the pool is not the side that binds)
  assert.deepEqual(overMaxSections(qaPairs, []).map((s) => [s.key, overMaxText(s)]), [["94-823 A", "21 / 20, +1 over"], ["94-834 B2", "33 / 31, +2 over"], ["94-834 C2", "27 / 25, +2 over"]]);
  assert.equal(overMaxText(loads.get("94-431 B2")), "33 / 33, shared with 94-834 B2");
  // one more student in the pair: 94-431 B2 is 1 over through the pool; 94-834 B2 is 3 over its own max, the tighter side
  const one = overMaxSections(qaPairs, [row("zzstu001", "94-834", "94-834 B2")]);
  assert.deepEqual(one.map((s) => [s.key, overMaxText(s)]), [["94-431 B2", "34 / 33, +1 over, shared with 94-834 B2"], ["94-823 A", "21 / 20, +1 over"], ["94-834 B2", "34 / 31, +3 over"], ["94-834 C2", "27 / 25, +2 over"]]);
});

test("D1: a shared max under 5 says 'check the data', never 'Over by N'; a group with a section without a max has no shared max (the own max decides)", () => {
  assert.equal(SHARED_MAX_MIN, 5);
  const tiny = [
    { course: "90-801", section: "A1", capacity: 2, enrolled: 7, ...room(0) },
    { course: "90-901", section: "A1", capacity: 2, enrolled: 3, ...room(0) },
    { course: "90-802", section: "A", capacity: 10, enrolled: 12, ...room(1) },
    { course: "90-902", section: "A", capacity: 0, enrolled: 4, ...room(1) },
  ];
  const over = overMaxSections(tiny, []);
  // a suspect pool keeps its "check the data" reading whole (pooled 10 / 4, +6); issue #114 adds 90-802 A, over its own max
  assert.deepEqual(over.map((s) => [s.key, s.sharedMax, s.overBy, s.checkData]), [["90-801 A1", 4, 6, true], ["90-802 A", 0, 2, false], ["90-901 A1", 4, 6, true]]);
  assert.equal(overMaxText(over[0]), "Shared max of 4 looks wrong — check the data: 10 / 4, shared with 90-901 A1");
  // the figure's events are the sections past their OWN max (7 / 2, 3 / 2, 12 / 10): the suspect pool's +6 is never written
  assert.equal(overMaxLine(overMaxFigure(tiny, []).over), "3 sections over the max: 90-801 A1 (7 / 2, +5 over), 90-802 A (12 / 10, +2 over), 90-901 A1 (3 / 2, +1 over)");
  const loads = sectionGroupLoads(tiny, []);
  // 90-802 A's room-mate has no max on file: the pair has no shared max, so (issue #114) its own max decides: 12 / 10
  // is 2 over (before #114 the pool alone read "16 / no max" and the section was never over)
  assert.deepEqual([loads.get("90-802 A").sharedMax, loads.get("90-802 A").overBy], [0, 2]);
  assert.equal(overMaxText(loads.get("90-802 A")), "12 / 10, +2 over");
  assert.equal(overMaxText(loads.get("90-902 A")), "4 / no max");
  // a section of its own room with a max under 5 is just a small class: never "check the data"
  const solo = sectionGroupLoads([{ course: "90-803", section: "A", capacity: 3, enrolled: 10, ...room(2) }], []).get("90-803 A");
  assert.deepEqual([solo.sharedMax, solo.overBy, solo.checkData, overMaxText(solo)], [3, 7, false, "10 / 3, +7 over"]);
  assert.equal(sharedMaxOf((k) => ({ a: 2, b: 31 })[k], "a", ["b"]), 33);
  assert.equal(sharedMaxOf((k) => ({ a: 2 })[k], "a", ["b"]), 0);
});

test("D2: only an overage above 0 is listed: at the max or under it never reads '+0' or '+-1'", () => {
  const at = [
    { course: "95-703", section: "A", capacity: 4, enrolled: 4, ...room(0) }, // at its max
    { course: "95-703", section: "B", capacity: 9, enrolled: 1, ...room(1) }, // under it
    { course: "94-704", section: "A", capacity: 30, enrolled: 2, ...room(2) },
    { course: "94-804", section: "A", capacity: 30, enrolled: 32, ...room(2) }, // 34 / 60 together
  ];
  // issue #114: 94-804 A holds 32 against its own max of 30, so it is over on its own side; its room-mate reads the pool
  assert.deepEqual(overMaxSections(at, []).map((s) => [s.key, overMaxText(s)]), [["94-804 A", "32 / 30, +2 over"]]);
  const texts = [...sectionGroupLoads(at, []).values()].map(overMaxText);
  assert.deepEqual(texts, ["4 / 4", "1 / 9", "34 / 60, shared with 94-804 A", "32 / 30, +2 over"]);
  assert.ok(texts.every((t) => !/\+0|\+-/.test(t)));
  assert.equal(overMaxText({ load: 5, capacity: 6, groupLoad: 12, sharedMax: 8, overBy: 4, checkData: false, sharedWith: ["90-801 A1"] }), "12 / 8, +4 over, shared with 90-801 A1");
});

// ---------- issue #114: the one seat rule for the gates ----------
const { hasSeat, seatsLeftOf, seatText } = await import("./over-max.ts");
const mw5 = [{ days: "MW", start: 1020, end: 1100 }];
const pair = (small, big) => [
  { course: "95-452", section: "A", room: "HBH 1206", mini: "F", meetings: mw5, ...small },
  { course: "95-752", section: "A", room: "HBH 1206", mini: "F", meetings: mw5, ...big },
];

test("issue #114: a seat is free only when the own max AND the room's pool have one; the refusal prints the side that binds", () => {
  // the issue's pair: 95-452 A (max 3, 2 enrolled) alone has a seat; with 95-752 A at 51 the pool is 53 / 38
  // (pins the per-section rule, under which hasSeat was true because 2 < 3)
  const alone = sectionGroupLoads(pair({ capacity: 3, enrolled: 2 }, { capacity: 35, enrolled: 0 }), []).get("95-452 A");
  assert.deepEqual([hasSeat(alone), seatsLeftOf(alone), seatText(alone)], [true, 1, "2 / 3"]);
  const full = sectionGroupLoads(pair({ capacity: 3, enrolled: 2 }, { capacity: 35, enrolled: 51 }), []).get("95-452 A");
  assert.deepEqual([hasSeat(full), seatsLeftOf(full), seatText(full)], [false, -15, "53 / 38, shared with 95-752 A"]);
  // the reverse disagreement (94-989 A in the sample build: 2 / 2 alone, 16 / 32 pooled): the own max still binds
  // (pins pure pooling, which would open a 2-seat section to 16 students)
  const own = sectionGroupLoads(pair({ capacity: 2, enrolled: 2 }, { capacity: 30, enrolled: 14 }), []).get("95-452 A");
  assert.deepEqual([hasSeat(own), seatsLeftOf(own), seatText(own)], [false, 0, "2 / 2"]);
  // a partner without a max: no shared max, so the pool does not gate; the own max alone does (pins "always has a seat")
  const noMax = sectionGroupLoads(pair({ capacity: 3, enrolled: 3 }, { capacity: 0, enrolled: 90 }), []).get("95-452 A");
  assert.deepEqual([hasSeat(noMax), seatsLeftOf(noMax), seatText(noMax), noMax.sharedMax], [false, 0, "3 / 3", 0]);
  assert.equal(hasSeat(sectionGroupLoads(pair({ capacity: 3, enrolled: 2 }, { capacity: 0, enrolled: 90 }), []).get("95-452 A")), true);
  // a suspect shared max (2 + 2 < SHARED_MAX_MIN): "check the data" on the report, the own max alone at the gate
  const suspect = sectionGroupLoads(pair({ capacity: 2, enrolled: 1 }, { capacity: 2, enrolled: 9 }), []).get("95-452 A");
  assert.deepEqual([suspect.checkData, hasSeat(suspect), seatsLeftOf(suspect), seatText(suspect)], [true, true, 1, "1 / 2"]);
  // a tie between the two remainders reads as the own max (today's wording)
  const tie = sectionGroupLoads(pair({ capacity: 3, enrolled: 2 }, { capacity: 35, enrolled: 34 }), []).get("95-452 A");
  assert.deepEqual([hasSeat(tie), seatsLeftOf(tie), seatText(tie)], [true, 1, "2 / 3"]);
  // no max anywhere: a seat, null left
  const open = sectionGroupLoads([{ course: "94-700", section: "A1", capacity: 0, enrolled: 50 }], []).get("94-700 A1");
  assert.deepEqual([hasSeat(open), seatsLeftOf(open)], [true, null]);
});

test("issue #114: the report reads the same side as the gate: over its own max inside a roomy pool is over, with its own numbers", () => {
  // the counterexample: 95-452 A holds 4 against its max of 3 while the pool is under (36 / 67); before #114 the report
  // read the pool alone and listed nothing, though the version write asked to confirm this very save
  const own = overMaxSections(pair({ capacity: 3, enrolled: 4 }, { capacity: 64, enrolled: 32 }), []);
  assert.deepEqual(own.map((s) => [s.key, s.load, s.capacity, s.groupLoad, s.sharedMax, s.overBy, overMaxText(s)]), [["95-452 A", 4, 3, 36, 67, 1, "4 / 3, +1 over"]]);
  assert.ok(!overMaxText(own[0]).includes("shared with"), "the pool is not the side that binds");
  assert.equal(overMaxLine(overMaxFigure(pair({ capacity: 3, enrolled: 4 }, { capacity: 64, enrolled: 32 }), []).over), "1 section over the max: 95-452 A (4 / 3, +1 over)");
  // the mirror: 95-452 A under its own max (2 / 3) but its room full past the pooled limit (53 / 38) reads the pool
  const pooled = overMaxSections(pair({ capacity: 3, enrolled: 2 }, { capacity: 35, enrolled: 51 }), []);
  assert.deepEqual(pooled.map((s) => [s.key, s.overBy, overMaxText(s)]), [["95-452 A", 15, "53 / 38, +15 over, shared with 95-752 A"], ["95-752 A", 16, "51 / 35, +16 over"]]);
  // the two sides agree with the gate: a section is listed exactly when hasSeat says it has no seat AND is past the limit
  for (const s of [...own, ...pooled]) assert.deepEqual([hasSeat(s), seatsLeftOf(s) < 0, seatText(s)], [false, true, overMaxText(s).replace(/, \+\d+ over/, "")]);
});

// ---------- round 2 (2026-10-31, #114, audit section 7): a room's seats are a physical limit ----------
const { overMaxFigure, overMaxFigureLine } = await import("./over-max.ts");
const { pushedOverCapacity, overCapacityMessage } = await import("./capacity.ts");
const scope = await import("./advisor-scope.ts");
const mw9 = [{ days: "MW", start: 540, end: 620 }];
const r2 = (course, section, o = {}) => ({ course, section, title: course, units: 12, mini: o.mini ?? "F", meetings: o.meetings ?? mw9,
  capacity: o.cap ?? 10, enrolled: o.enrolled ?? 0, room: o.room ?? "HBH 1002", roomCapacity: o.roomCap ?? 10, maxEnrollment: o.cap ?? 10 });
const r2ds = (sections, students = [], programs = []) => ({ sections, students, programs, exemptions: {}, placements: {} });

test("round 2: 6 + 6 taken elsewhere in a 10-seat room is over in the figure and refused by every gate, naming the room", () => {
  const pair = [r2("90-401", "A1", { enrolled: 6 }), r2("90-801", "A1", { enrolled: 6, room: "hbh-1002" })];
  const g = sectionGroupLoads(pair, []).get("90-401 A1");
  assert.deepEqual([g.groupLoad, g.sharedMax, g.overBy, g.sharedWith, g.room, g.roomSeats, hasSeat(g)], [12, 10, 2, ["90-801 A1"], "HBH 1002", 10, false]);
  assert.equal(seatText(g), "12 / 10, shared with 90-801 A1 in HBH 1002 (10 seats)");
  // Builder's decision 4 (2026-11-05): the room past its seats is ONE event of the figure (each section is within its
  // own max of 10), on both members, named once; the gates still refuse both (hasSeat false above)
  assert.deepEqual(sectionGroupLoads(pair, []).get("90-801 A1").roomEvents.map((e) => [e.key, e.load, e.capacity, e.overBy]), [["HBH 1002 · 90-401 A1 + 90-801 A1", 12, 10, 2]]);
  assert.equal(
    overMaxFigureLine(overMaxFigure(pair, [])),
    "1 room past its seats: HBH 1002 · 90-401 A1 + 90-801 A1 (12 / 10 seats, +2 over)",
  );
  // the version write (Review, Ask, advisor approvals): the room at 10 (5 + 5), the 11th student needs a confirmation
  const full = [r2("90-401", "A1", { enrolled: 5 }), r2("90-801", "A1", { enrolled: 5 })];
  const pushed = pushedOverCapacity([], [["x1", "90-401", "90-401 A1", false]], full);
  assert.deepEqual(pushed, [{ key: "90-401 A1", load: 11, capacity: 10, sharedWith: ["90-801 A1"], room: "HBH 1002", roomSeats: 10 }]);
  assert.equal(overCapacityMessage(pushed), "This change would put 90-401 A1 (11 / 10, shared with 90-801 A1 in HBH 1002 (10 seats)) over the section max or the room's seats. Confirm that you want to go over the max.");
  // an advisor request and Ask's target check read the same verdict, and the refusal names the room and its seats
  const ds = r2ds(full, [{ andrewId: "x1", program: "P1" }], [{ name: "P1", coreCourses: ["90-401"] }]);
  assert.equal(scope.changeTargets(ds, [], "x1", "90-401").targets.find((t) => t.key === "90-401 A1").verdict, "full");
  assert.deepEqual(scope.checkChangeRequest(ds, [], [["x1", "90-401", "needs a seat"]], { student: "x1", course: "90-401", to: "90-401 A1" }), {
    ok: false,
    reason: "90-401 A1 is full (10 / 10, shared with 90-801 A1 in HBH 1002 (10 seats)); a section can't go over its max.",
  });
});

test("round 2: only sections meeting at the same moment share the room; the seats bind across programs and outside enrollment", () => {
  const at = (days, start, end) => [{ days, start, end }];
  // another slot, back to back, or mini 1 against mini 2: each its own max (6 / 10), nothing shared
  for (const [b, why] of [[{ meetings: at("TR", 540, 620) }, "another day"], [{ meetings: at("MW", 620, 700) }, "back to back"], [{ mini: "2" }, "mini 2 vs mini 1"]]) {
    const g = sectionGroupLoads([r2("90-401", "A1", { enrolled: 6, mini: "1" }), r2("90-801", "A1", { enrolled: 6, ...b })], []).get("90-401 A1");
    assert.deepEqual([g.sharedWith, hasSeat(g), seatsLeftOf(g)], [[], true, 4], why);
  }
  // overlapping times (9:30 against 9:00) and a full-semester section against a mini: one room
  for (const b of [{ meetings: at("MW", 570, 650) }, { mini: "1" }]) {
    const g = sectionGroupLoads([r2("90-401", "A", { enrolled: 6 }), r2("90-801", "A1", { enrolled: 6, ...b })], []).get("90-401 A");
    assert.deepEqual([g.groupLoad, g.sharedMax, hasSeat(g)], [12, 10, false]);
  }
  // two programs' students (BIDA in 90-401, MISM in 90-801) plus 3 + 2 taken outside the run: 10 / 10, so a BIDA
  // advisor's request for the 11th seat is refused though 90-401 A1 alone is 5 / 10
  const sections = [r2("90-401", "A1", { enrolled: 3 }), r2("90-801", "A1", { enrolled: 2 }), r2("90-401", "A2", { room: "HBH 2001", roomCap: 40, cap: 40 })];
  const rows = [["b1", "90-401", "90-401 A1", false], ["b2", "90-401", "90-401 A1", false], ["m1", "90-801", "90-801 A1", false], ["m2", "90-801", "90-801 A1", false], ["m3", "90-801", "90-801 A1", false]];
  const students = [...["b1", "b2", "b3"].map((a) => ({ andrewId: a, program: "BIDA" })), ...["m1", "m2", "m3", "m4"].map((a) => ({ andrewId: a, program: "MISM" }))];
  const ds = r2ds(sections, students, [{ name: "BIDA", coreCourses: ["90-401"] }, { name: "MISM", coreCourses: ["90-801"] }]);
  const loads = sectionGroupLoads(sections, rows);
  assert.deepEqual(["90-401 A1", "90-801 A1"].map((k) => [loads.get(k).load, loads.get(k).groupLoad, hasSeat(loads.get(k))]), [[5, 10, false], [5, 10, false]]);
  const targets = scope.changeTargets(ds, rows, "b3", "90-401").targets.map((t) => [t.key, t.verdict, t.seatsLeft]);
  assert.deepEqual(targets, [["90-401 A1", "full", 0], ["90-401 A2", "ok", 40]]);
  // an approved override (a confirmed 11th seat) is a real assignment: the room reads 11 / 10 and the next seat in
  // the partner section still needs a confirmation; a move OUT of the room needs none
  const over = [...rows, ["b3", "90-401", "90-401 A1", false]];
  assert.equal(seatText(sectionGroupLoads(sections, over).get("90-801 A1")), "11 / 10, shared with 90-401 A1 in HBH 1002 (10 seats)");
  assert.deepEqual(pushedOverCapacity(over, [...over, ["m4", "90-801", "90-801 A1", false]], sections).map((p) => [p.key, p.load, p.capacity]), [["90-801 A1", 12, 10]]);
  assert.deepEqual(pushedOverCapacity(over, over.map((r) => (r[0] === "b3" ? ["b3", "90-401", "90-401 A2", false] : r)), sections), []);
});

test("round 2: room seats unknown, TBA and members that disagree", () => {
  // nobody knows the seats: round 9's sum of the maxes (15 + 5), and a confirmation says the seats are unknown
  const unknown = [r2("90-401", "A1", { enrolled: 10, cap: 15, roomCap: 0 }), r2("90-801", "A1", { enrolled: 10, cap: 5, roomCap: 0 })];
  const g = sectionGroupLoads(unknown, []).get("90-401 A1");
  assert.deepEqual([g.groupLoad, g.sharedMax, g.roomSeats, hasSeat(g)], [20, 20, 0, false]);
  assert.equal(seatText(g), "20 / 20, shared with 90-801 A1", "the seat text names a room only when its seats are known");
  assert.equal(
    overCapacityMessage(pushedOverCapacity([], [["x", "90-401", "90-401 A1", false]], unknown)),
    "This change would put 90-401 A1 (21 / 20, shared with 90-801 A1 in HBH 1002 (room seats unknown)) over the section max. Confirm that you want to go over the max.",
  );
  // TBA never pools, seats or not: 6 / 10 each
  const tba = sectionGroupLoads([r2("90-401", "A1", { enrolled: 6, room: "TBA" }), r2("90-801", "A1", { enrolled: 6, room: "TBA" })], []);
  assert.deepEqual([...tba.values()].map((x) => [x.sharedWith, hasSeat(x)]), [[[], true], [[], true]]);
  // the room sheet says 12 on one row and an edit says 8 on the other: the smaller, 8
  const g2 = sectionGroupLoads([r2("90-401", "A1", { enrolled: 4, roomCap: 12 }), r2("90-801", "A1", { enrolled: 4, roomCap: 8 })], []).get("90-401 A1");
  assert.deepEqual([g2.sharedMax, seatsLeftOf(g2), hasSeat(g2)], [8, 0, false]);
});

test("round 2 review: the save gate reads each moment, so a room newly past its seats on another day needs a confirmation", () => {
  // HBH 1002, 10 seats, each section max 20: 90-401 A meets MW, 90-801 A meets M, 90-401 C meets W, 5 taken outside each
  const s = (course, section, days) => r2(course, section, { enrolled: 5, cap: 20, meetings: [{ days, start: 540, end: 620 }] });
  const secs = [s("90-401", "A", "MW"), s("90-801", "A", "M"), s("90-401", "C", "W")];
  const before = [["x00000001", "90-401", "90-401 C", false]]; // Monday 10 / 10, Wednesday 11 / 10 (already over)
  const after = [["x00000001", "90-401", "90-401 A", false]]; // Monday 11 / 10 (newly over), Wednesday 11 / 10
  assert.deepEqual(pushedOverCapacity(before, after, secs), [{ key: "90-401 A", load: 11, capacity: 10, sharedWith: ["90-801 A"], room: "HBH 1002", roomSeats: 10 }]);
  // back again: Monday drops to 10, Wednesday stays 11 / 10 with the same sections, nothing new is past the seats
  assert.deepEqual(pushedOverCapacity(after, before, secs), []);
  // a swap inside a room that is over: the room holds no one more, but 90-401 A goes past its own max of 5
  const own = [r2("90-401", "A", { enrolled: 5, cap: 5 }), r2("90-801", "A", { enrolled: 6, cap: 20 })];
  const rows = [["x00000001", "90-801", "90-801 A", false]];
  assert.deepEqual(pushedOverCapacity(rows, [["x00000001", "90-401", "90-401 A", false]], own), [{ key: "90-401 A", load: 6, capacity: 5 }]);
});

test("round 2 review: advisors and Ask read a move inside one room with the student's own seat given back first", () => {
  // 90-401 A1 (MW 9:00-10:20) and A2 (MW 9:30-10:50) share HBH 1002 (10 seats), max 20, 4 taken outside each; the
  // overlap holds 10 / 10 with x00000001 in A1 and x00000002 in A2
  const secs = [r2("90-401", "A1", { enrolled: 4, cap: 20 }), r2("90-401", "A2", { enrolled: 4, cap: 20, meetings: [{ days: "MW", start: 570, end: 650 }] })];
  const students = ["x00000001", "x00000002", "x00000003"].map((a) => ({ andrewId: a, program: "P" }));
  const ds = r2ds(secs, students, [{ name: "P", coreCourses: ["90-401"] }]);
  const rows = [["x00000001", "90-401", "90-401 A1", false], ["x00000002", "90-401", "90-401 A2", false]];
  assert.deepEqual(scope.checkChangeRequest(ds, rows, [], { student: "x00000001", course: "90-401", to: "90-401 A2" }), { ok: true, from: "90-401 A1", toCourse: "90-401", kind: "move", load: 5, capacity: 20 });
  assert.deepEqual(scope.changeTargets(ds, rows, "x00000001", "90-401").targets.map((t) => [t.key, t.verdict, t.groupLoad, t.seatsLeft]), [["90-401 A1", "current", 10, 0], ["90-401 A2", "ok", 9, 1]]);
  // the save gate agrees: the room stays at 10 / 10
  assert.deepEqual(pushedOverCapacity(rows, [["x00000001", "90-401", "90-401 A2", true], rows[1]], secs), []);
  // a student coming from outside the room is still refused
  assert.deepEqual(scope.checkChangeRequest(ds, rows, [["x00000003", "90-401", "needs a seat"]], { student: "x00000003", course: "90-401", to: "90-401 A2" }), {
    ok: false,
    reason: "90-401 A2 is full (10 / 10, shared with 90-401 A1 in HBH 1002 (10 seats)); a section can't go over its max.",
  });
});

test("round 2 review (Codex P2): a section alone in a room whose seats are known is held to those seats", () => {
  // 90-401 A1: own max 40, 10 taken outside, meeting in HBH 3001 (5 seats) with no other section there at that time
  const alone = r2("90-401", "A1", { enrolled: 10, cap: 40, room: "HBH 3001", roomCap: 5 });
  const g = sectionGroupLoads([alone], []).get("90-401 A1");
  assert.deepEqual([g.load, g.groupLoad, g.sharedMax, g.sharedWith, g.room, g.roomSeats, g.overBy, hasSeat(g)], [10, 10, 5, [], "HBH 3001", 5, 5, false]);
  assert.equal(seatText(g), "10 / 5, in HBH 3001 (5 seats)");
  assert.equal(overMaxText(g), "10 / 5, +5 over, in HBH 3001 (5 seats)");
  // the save gate asks before the 10th student, and the confirmation names the room
  const full = r2("90-401", "A1", { enrolled: 9, cap: 40, room: "HBH 3001", roomCap: 5 });
  const pushed = pushedOverCapacity([], [["x2", "90-401", "90-401 A1", false]], [full]);
  assert.deepEqual(pushed, [{ key: "90-401 A1", load: 10, capacity: 5, sharedWith: [], room: "HBH 3001", roomSeats: 5 }]);
  assert.equal(overCapacityMessage(pushed), "This change would put 90-401 A1 (10 / 5, in HBH 3001 (5 seats)) over the section max or the room's seats. Confirm that you want to go over the max.");
  // a later meeting in a smaller room is counted though the first row's room is big
  const later = r2("90-401", "A2", { enrolled: 6, cap: 40, room: "HBH 1002", roomCap: 40,
    meetings: [{ days: "MW", start: 540, end: 620 }, { days: "F", start: 540, end: 620, room: "HBH 3001", roomCapacity: 5 }] });
  const l = sectionGroupLoads([later], []).get("90-401 A2");
  assert.deepEqual([l.sharedMax, l.room, l.overBy, hasSeat(l)], [5, "HBH 3001", 1, false]);
  // a room whose seats are unknown still leaves the section's own max in charge
  const open = sectionGroupLoads([r2("90-401", "A3", { enrolled: 6, cap: 10, roomCap: 0 })], []).get("90-401 A3");
  assert.deepEqual([open.sharedMax, open.overBy, hasSeat(open), seatText(open)], [10, 0, true, "6 / 10"]);
});
