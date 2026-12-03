import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs"; // capacity.ts imports ./over-max (round 9)
const { overCapacityMessage, pushedOverCapacity, sectionLoads } = await import("./capacity.ts");

const sections = [
  { course: "95-891", section: "A", capacity: 2, enrolled: 1 },
  { course: "95-891", section: "B", capacity: 5, enrolled: 0 },
  { course: "94-700", section: "A1", capacity: 0 },
];
const row = (id, course, key) => [id, course, key, false];

test("load = seats taken outside the run + students placed", () => {
  const load = sectionLoads([row("zzstu001", "95-891", "95-891 A")], sections);
  assert.equal(load.get("95-891 A"), 2);
  assert.equal(load.get("95-891 B"), 0);
});

test("a move into a full section is reported; a move that stays within the max is not", () => {
  const before = [row("zzstu001", "95-891", "95-891 A")]; // 1 enrolled + 1 = 2 / 2
  const into = [...before, row("zzstu002", "95-891", "95-891 A")];
  assert.deepEqual(pushedOverCapacity(before, into, sections), [{ key: "95-891 A", load: 3, capacity: 2 }]);
  const elsewhere = [...before, row("zzstu002", "95-891", "95-891 B")];
  assert.deepEqual(pushedOverCapacity(before, elsewhere, sections), []);
});

test("an already-over section that gains nobody is not pushed; no max on file is never over", () => {
  const before = [row("zzstu001", "95-891", "95-891 A"), row("zzstu002", "95-891", "95-891 A")]; // 3 / 2
  assert.deepEqual(pushedOverCapacity(before, before, sections), []);
  const unlimited = Array.from({ length: 50 }, (_, i) => row(`zzstu${i}`, "94-700", "94-700 A1"));
  assert.deepEqual(pushedOverCapacity([], unlimited, sections), []);
});

test("a swap keeps loads, so it never needs the over-max confirmation", () => {
  const before = [row("zzstu001", "95-891", "95-891 A"), row("zzstu002", "95-891", "95-891 B")];
  const swapped = [row("zzstu001", "95-891", "95-891 B"), row("zzstu002", "95-891", "95-891 A")];
  assert.deepEqual(pushedOverCapacity(before, swapped, sections), []);
});

test("message names the sections", () => {
  assert.match(overCapacityMessage([{ key: "95-891 A", load: 3, capacity: 2 }]), /95-891 A \(3 \/ 2\).*Confirm/);
});

const { capacityRows, capacityStatus, filterCapacity, programsBySection } = await import("./capacity.ts");

const rep = (key, load, capacity, extra = {}) => {
  const [course, section] = key.split(" ");
  return { key, course, section, title: "", times: "", totalLoad: load, capacity, ...extra };
};

test("status: over, at max, near (>= 90%), ok, no max on file", () => {
  assert.equal(capacityStatus(31, 30), "over");
  assert.equal(capacityStatus(30, 30), "full");
  assert.equal(capacityStatus(27, 30), "near");
  assert.equal(capacityStatus(26, 30), "ok");
  assert.equal(capacityStatus(50, null), "unknown");
  assert.equal(capacityStatus(50, 0), "unknown");
});

test("every section is listed, over-max first (most over first), then at max, near max, then the rest", () => {
  const rows = capacityRows(
    [
      rep("95-891 A", 10, 40),
      rep("95-891 B", 40, 40),
      rep("90-707 A", 33, 30, { capacityNote: "Over its max by 3" }),
      rep("90-707 B", 35, 30),
      rep("94-700 A1", 28, 30),
      rep("94-700 B1", 12, null),
    ],
    new Map(),
  );
  assert.deepEqual(
    rows.map((r) => r.key),
    ["90-707 B", "90-707 A", "95-891 B", "94-700 A1", "95-891 A", "94-700 B1"],
  );
  assert.equal(rows.length, 6);
  assert.equal(rows[1].note, "Over its max by 3");
  assert.equal(rows[0].seatsLeft, -5);
});

test("filters by course and by program", () => {
  const programs = programsBySection(
    [
      ["zzstu001", "95-891", "95-891 A", false],
      ["zzstu002", "95-891", "95-891 B", false],
      ["zzstu003", "90-707", "90-707 A", false],
    ],
    new Map([["zzstu001", "BIDA"], ["zzstu002", "MISM"], ["zzstu003", "BIDA"]]),
  );
  const rows = capacityRows([rep("95-891 A", 1, 5), rep("95-891 B", 1, 5), rep("90-707 A", 1, 5)], programs);
  assert.deepEqual(filterCapacity(rows, { course: "95-891", program: "" }).map((r) => r.key).sort(), ["95-891 A", "95-891 B"]);
  assert.deepEqual(filterCapacity(rows, { course: "", program: "BIDA" }).map((r) => r.key).sort(), ["90-707 A", "95-891 A"]);
  assert.deepEqual(filterCapacity(rows, { course: "95-891", program: "BIDA" }).map((r) => r.key), ["95-891 A"]);
  assert.equal(filterCapacity(rows, { course: "", program: "" }).length, 3);
});

// ---------- B2: shared rooms count once, manual edits keep counts right, "max unknown" ----------
const { STATUS_LABEL } = await import("./capacity.ts");

test("sections sharing a room and time are counted together toward the shared max (round 9: the sum of their maxes)", () => {
  const rows = capacityRows(
    [
      { key: "90-707 A", course: "90-707", title: "", section: "A", times: "MW 9:30-10:50", totalLoad: 3, existingEnrolled: 1, assigned: 2, groupLoad: 6, sharedWith: "95-888 A", capacity: 2 },
      { key: "95-888 A", course: "95-888", title: "", section: "A", times: "MW 9:30-10:50", totalLoad: 3, existingEnrolled: 0, assigned: 3, groupLoad: 6, sharedWith: "90-707 A", capacity: 3 },
      { key: "94-700 A1", course: "94-700", title: "", section: "A1", times: "", totalLoad: 4, capacity: null },
    ],
    new Map(),
  );
  // issue #114: each row shows the side that binds. 90-707 A is 1 over its own max (3 / 2) and 1 over the pool (6 / 5):
  // a tie reads as its own; 95-888 A (3 / 3 alone) is over only through the pool, 6 / 5
  const a = rows.find((r) => r.key === "90-707 A");
  assert.equal(a.load, 3);
  assert.equal(a.status, "over");
  assert.equal(a.seatsLeft, -1);
  assert.deepEqual([a.capacity, a.checkData], [2, false]);
  assert.deepEqual([a.existing, a.placed, a.sharedWith], [1, 2, "95-888 A"]);
  const b = rows.find((r) => r.key === "95-888 A");
  assert.deepEqual([b.load, b.capacity, b.seatsLeft, b.status], [6, 5, -1, "over"]);
  const unknown = rows.find((r) => r.key === "94-700 A1");
  assert.equal(unknown.status, "unknown");
  assert.equal(STATUS_LABEL.unknown, "Max unknown");
});

test("round 9 (QA D1): 94-431 B2 (max 2) with 94-834 B2 (max 31) reads 33 / 33, at max, not 'Over by 31'", () => {
  const pair = (sharedMax) =>
    capacityRows(
      [
        { key: "94-431 B2", course: "94-431", title: "", section: "B2", times: "", totalLoad: 0, groupLoad: 33, sharedWith: "94-834 B2", capacity: 2, ...sharedMax },
        { key: "94-834 B2", course: "94-834", title: "", section: "B2", times: "", totalLoad: 33, groupLoad: 33, sharedWith: "94-431 B2", capacity: 31, ...sharedMax },
      ],
      new Map(),
    );
  // a report from before round 9 (no sharedMax): the same rule over the rows; the engine's sharedMax when it is there.
  // Issue #114: 94-834 B2 holds 33 against its own max of 31, the tighter side: over by 2 with its own numbers
  for (const rows of [pair({}), pair({ sharedMax: 33 })]) {
    assert.deepEqual(rows.map((r) => [r.key, r.load, r.capacity, r.seatsLeft, r.status, r.checkData]), [
      ["94-834 B2", 33, 31, -2, "over", false],
      ["94-431 B2", 33, 33, 0, "full", false],
    ]);
  }
  // a shared max under 5 is flagged; a group with no shared max is never over
  const tiny = capacityRows(
    [
      { key: "90-801 A1", course: "90-801", title: "", section: "A1", times: "", totalLoad: 7, groupLoad: 10, sharedWith: "90-901 A1", capacity: 2 },
      { key: "90-901 A1", course: "90-901", title: "", section: "A1", times: "", totalLoad: 3, groupLoad: 10, sharedWith: "90-801 A1", capacity: 2 },
      { key: "90-802 A", course: "90-802", title: "", section: "A", times: "", totalLoad: 12, groupLoad: 16, sharedWith: "90-902 A", capacity: 10 },
      { key: "90-902 A", course: "90-902", title: "", section: "A", times: "", totalLoad: 4, groupLoad: 16, sharedWith: "90-802 A", capacity: null },
    ],
    new Map(),
  );
  // round 9 review: "check the data", as on the figure, never "over"; issue #114: a pool with no shared max does not
  // count, so 90-802 A is held to its own max (12 / 10, over) and only the section without a max is "unknown"
  assert.deepEqual(tiny.map((r) => [r.key, r.capacity, r.status, r.checkData]), [
    ["90-802 A", 10, "over", false],
    ["90-801 A1", 4, "check", true],
    ["90-901 A1", 4, "check", true],
    ["90-902 A", null, "unknown", false],
  ]);
});

// Review round 9: Section capacity painted a shared max under 5 red ("2 over the max", "Over by 2") while the figure
// on the same page listed it under "Check the data" and counted 0 over.
test("Section capacity: a shared max under 5 is 'Check the data', not over, and out of the over count", () => {
  const rows = capacityRows(
    [
      { key: "94-431 B2", course: "94-431", title: "", section: "B2", times: "", totalLoad: 3, groupLoad: 6, sharedWith: "94-834 B2", capacity: 2 },
      { key: "94-834 B2", course: "94-834", title: "", section: "B2", times: "", totalLoad: 3, groupLoad: 6, sharedWith: "94-431 B2", capacity: 2 },
      { key: "95-703 A", course: "95-703", title: "", section: "A", times: "", totalLoad: 41, capacity: 40 },
    ],
    new Map(),
  );
  assert.deepEqual(rows.map((r) => [r.key, r.status]), [["95-703 A", "over"], ["94-431 B2", "check"], ["94-834 B2", "check"]], "over first, then check");
  assert.equal(rows.filter((r) => r.status === "over").length, 1);
  assert.equal(STATUS_LABEL.check, "Check the data");
  const panel = readFileSync(new URL("../app/(app)/results/SectionCapacity.tsx", import.meta.url), "utf8");
  assert.match(panel, /const over = all\.filter\(\(r\) => r\.status === "over"\)\.length;/);
  assert.match(panel, /\{check\} to check the data/);
  assert.match(panel, /render: capacityWhy,/);
});

test("move, swap and undo keep the loads right (each version is recomputed from its assignments)", () => {
  const secs = [
    { course: "95-891", section: "A", capacity: 2, enrolled: 1 },
    { course: "95-891", section: "B", capacity: 5, enrolled: 0 },
  ];
  const v1 = [row("zzstu001", "95-891", "95-891 A"), row("zzstu002", "95-891", "95-891 B")];
  const v2 = [row("zzstu001", "95-891", "95-891 B"), row("zzstu002", "95-891", "95-891 B")]; // move
  const v3 = [row("zzstu001", "95-891", "95-891 B"), row("zzstu002", "95-891", "95-891 A")]; // swap-like edit
  const v4 = v1; // undo back to v1
  const loads = (v) => [sectionLoads(v, secs).get("95-891 A"), sectionLoads(v, secs).get("95-891 B")];
  assert.deepEqual(loads(v1), [2, 1]);
  assert.deepEqual(loads(v2), [1, 2]);
  assert.deepEqual(loads(v3), [2, 1]);
  assert.deepEqual(loads(v4), [2, 1]);
  assert.deepEqual(pushedOverCapacity(v1, v2, secs), []);
});

// ---------- issue #114: the version-write gate counts a shared room together ----------
test("issue #114: a move into the emptier half of a shared room past the shared max is pushed, listed once; sections without room data are checked one by one", () => {
  const mw5 = [{ days: "MW", start: 1020, end: 1100 }];
  const shared = [
    { course: "95-452", section: "A", capacity: 3, enrolled: 2, room: "HBH 1206", mini: "F", meetings: mw5 },
    { course: "95-752", section: "A", capacity: 35, enrolled: 51, room: "HBH 1206", mini: "F", meetings: mw5 },
    { course: "95-452", section: "B", capacity: 40, enrolled: 0, room: "HBH 1007", mini: "F", meetings: mw5 },
  ];
  const before = [row("zzstu001", "95-452", "95-452 B")];
  const into = [row("zzstu001", "95-452", "95-452 A")]; // 95-452 A alone 3 / 3, the pair 54 / 38
  // pins the per-section rule (3 <= 3: nothing pushed) and a pooled rule keyed on the group's growth (both members listed)
  assert.deepEqual(pushedOverCapacity(before, into, shared), [{ key: "95-452 A", load: 54, capacity: 38, sharedWith: ["95-752 A"], room: "HBH 1206", roomSeats: 0 }]);
  assert.match(overCapacityMessage(pushedOverCapacity(before, into, shared)), /^This change would put 95-452 A \(54 \/ 38, shared with 95-752 A in HBH 1206 \(room seats unknown\)\) over the section max\./);
  // the same sections without rooms (an older catalog): one by one, so 3 / 3 is within the max
  assert.deepEqual(pushedOverCapacity(before, into, shared.map((s) => ({ ...s, room: undefined }))), []);
  // a swap inside the room (one student out of 95-752 A, one into 95-452 A) adds nobody to it: the pool stays 40 / 38
  // and nothing is pushed (pins a rule keyed on the own load alone, which listed 95-452 A as "40 / 38, shared with")
  const pool = shared.map((s) => (s.course === "95-752" ? { ...s, enrolled: 37 } : s));
  assert.deepEqual(pushedOverCapacity([row("zzstu002", "95-752", "95-752 A")], [row("zzstu001", "95-452", "95-452 A")], pool), []);
  // the own max still binds inside a shared room: 2 / 2 with a pool of 16 / 32 is pushed as "3 / 2", today's wording
  const tiny = [
    { course: "94-989", section: "A", capacity: 2, enrolled: 2, room: "HBH 1206", mini: "F", meetings: mw5 },
    { course: "94-889", section: "A", capacity: 30, enrolled: 14, room: "HBH 1206", mini: "F", meetings: mw5 },
  ];
  assert.deepEqual(pushedOverCapacity([], [row("zzstu001", "94-989", "94-989 A")], tiny), [{ key: "94-989 A", load: 3, capacity: 2 }]);
});

// Round 2 docs review (2026-10-31): the Results tooltip and Why column still said "same room and time" after pools
// became the sections in one room at an overlapping moment; one wording, in capacity.ts, for both.
test("round 2: the Results pool wording says 'in the same room at the same time', never 'same room and time'", async () => {
  const { capacityWhy, loadTitle } = await import("./capacity.ts");
  const rows = capacityRows(
    [
      { key: "94-431 B2", course: "94-431", title: "", section: "B2", times: "", totalLoad: 3, groupLoad: 6, existingEnrolled: 1, assigned: 2, sharedWith: "94-834 B2", capacity: 2 },
      { key: "94-834 B2", course: "94-834", title: "", section: "B2", times: "", totalLoad: 3, groupLoad: 6, sharedWith: "94-431 B2", capacity: 2 },
      { key: "95-703 A", course: "95-703", title: "", section: "A", times: "", totalLoad: 41, existingEnrolled: 0, assigned: 41, capacity: 40, capacityNote: "" },
      { key: "95-888 A", course: "95-888", title: "", section: "A", times: "", totalLoad: 10, groupLoad: 20, existingEnrolled: 4, assigned: 6, sharedWith: "90-707 A", capacity: 30, sharedMax: 31, checkData: false },
      { key: "90-707 A", course: "90-707", title: "", section: "A", times: "", totalLoad: 10, groupLoad: 20, sharedWith: "95-888 A", capacity: 30, sharedMax: 31, checkData: false },
    ],
    new Map(),
  );
  const by = new Map(rows.map((r) => [r.key, r]));
  assert.equal(loadTitle(by.get("94-431 B2")), "1 taken elsewhere + 2 placed by this run, with 94-834 B2 (in the same room at the same time)");
  assert.equal(loadTitle(by.get("95-703 A")), "0 taken elsewhere + 41 placed by this run");
  assert.equal(capacityWhy(by.get("94-431 B2")), "Shared max of 4 looks wrong — check the data (in the same room at the same time as 94-834 B2).");
  assert.equal(capacityWhy(by.get("95-703 A")), "Placed past the max because no other seat fit.");
  assert.equal(capacityWhy(by.get("95-888 A")), "* counted together with 90-707 A (in the same room at the same time).");
  const panel = readFileSync(new URL("../app/(app)/results/SectionCapacity.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(panel, /same room and time|same room, same time/);
  assert.match(panel, /title=\{loadTitle\(r\)\}/);
});

// PR 3 review (finding 9): a balancing note follows a shared section's "counted together" line, never replaces it.
test("PR 3: a section within its max keeps its shared-room line and adds the engine's balancing note after it", async () => {
  const { capacityWhy } = await import("./capacity.ts");
  const rows = capacityRows(
    [
      { key: "95-888 A", course: "95-888", title: "", section: "A", times: "", totalLoad: 10, groupLoad: 20, sharedWith: "90-707 A", capacity: 30, sharedMax: 31, checkData: false, capacityNote: "Uneven by 4.0: No single move evens this out." },
      { key: "95-888 B", course: "95-888", title: "", section: "B", times: "", totalLoad: 4, capacity: 30, capacityNote: "Uneven by 4.0: No single move evens this out." },
    ],
    new Map(),
  );
  const by = new Map(rows.map((r) => [r.key, r]));
  assert.equal(capacityWhy(by.get("95-888 A")), "* counted together with 90-707 A (in the same room at the same time). Uneven by 4.0: No single move evens this out.");
  assert.equal(capacityWhy(by.get("95-888 B")), "Uneven by 4.0: No single move evens this out.");
});

// 2026-11-20 (the owner: Erin does not need notes about classes no program uses)
test("the program-class filter runs after the rows are worked out: a shown section still counts its hidden partner", () => {
  const rows = capacityRows(
    [
      { key: "94-431 B2", course: "94-431", title: "", section: "B2", times: "", totalLoad: 0, groupLoad: 33, sharedWith: "94-834 B2", capacity: 2, sharedMax: 33 },
      { key: "94-834 B2", course: "94-834", title: "", section: "B2", times: "", totalLoad: 33, groupLoad: 33, sharedWith: "94-431 B2", capacity: 31, sharedMax: 33 },
      { key: "90-898 A", course: "90-898", title: "", section: "A", times: "", totalLoad: 70, capacity: 40, roomEvent: "HBH A301 · 90-898 A" },
      { key: "90-700 A", course: "90-700", title: "", section: "A", times: "", totalLoad: 4, capacity: 40 },
    ],
    new Map(),
  );
  const use = new Set(["94-834"]);
  const shown = filterCapacity(rows, { course: "", program: "", use });
  // 94-431 B2 (no program uses it) is hidden; 90-898 A is OVER ROOM, so it shows whatever the class
  assert.deepEqual(shown.map((r) => r.key), ["90-898 A", "94-834 B2"]);
  const kept = shown.find((r) => r.key === "94-834 B2");
  assert.deepEqual([kept.load, kept.capacity, kept.sharedWith], [33, 31, "94-431 B2"], "the hidden partner is still counted and named");
  // the same rows unfiltered (null, or no `use`) are every row, unchanged
  assert.deepEqual(filterCapacity(rows, { course: "", program: "", use: null }), rows);
  assert.deepEqual(filterCapacity(rows, { course: "", program: "" }), rows);
});

// 2026-11-20: a row past a room is never hidden, also when its shared max looks wrong ("check" wins the status), and
// whatever program uses it, as Section balance keeps the course by its room event
test("a row with a room event and a suspect shared max still shows in the default view", () => {
  const rows = capacityRows(
    [
      { key: "90-801 A", course: "90-801", title: "", section: "A", times: "", totalLoad: 3, groupLoad: 6, sharedWith: "90-801 B", capacity: 2, sharedMax: 2, checkData: true, roomEvent: "HBH 1004 · 90-801 A + 90-801 B" },
      { key: "90-801 B", course: "90-801", title: "", section: "B", times: "", totalLoad: 3, groupLoad: 6, sharedWith: "90-801 A", capacity: 2, sharedMax: 2, checkData: true },
      { key: "90-700 A", course: "90-700", title: "", section: "A", times: "", totalLoad: 4, capacity: 40 },
    ],
    new Map(),
  );
  const a = rows.find((r) => r.key === "90-801 A");
  assert.deepEqual([a.status, a.overRoom], ["check", true]);
  const shown = filterCapacity(rows, { course: "", program: "", use: new Set(["95-891"]) });
  assert.deepEqual(shown.map((r) => r.key), ["90-801 A"]);
});
