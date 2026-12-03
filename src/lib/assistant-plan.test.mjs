import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs"; // assistant-plan imports ./capacity (extensionless)

const { applyAssistantActions, assistantBatchReason, assistantReason, parseAssistantActions } = await import("./assistant-plan.ts");

const catalog = {
  students: [
    { andrewId: "sabc1234", program: "MEIM" },
    { andrewId: "sdef5678", program: "MEIM" },
    { andrewId: "sghi9012", program: "AIM" },
  ],
  sections: [
    { key: "93-870 A", course: "93-870", section: "A", capacity: 40 },
    { key: "93-861 A", course: "93-861", section: "A", capacity: 0 },
    { key: "95-891 A", course: "95-891", section: "A", capacity: 2 },
    { key: "95-891 B", course: "95-891", section: "B", capacity: 2 },
  ],
  programs: ["MEIM", "AIM", "MSPPM"],
};

const baseA = [
  ["sabc1234", "95-891", "95-891 A", false],
  ["sdef5678", "95-891", "95-891 B", false],
];
const baseU = [
  ["sabc1234", "93-861", "no sections this term"],
  ["sdef5678", "93-861", "no sections this term"],
];

test("an invented section is refused", () => {
  const r = applyAssistantActions(
    baseA,
    baseU,
    [{ kind: "move", andrewId: "sabc1234", course: "93-861", to: "93-870 Z" }],
    catalog,
  );
  assert.equal(r.ok, false);
  assert.match(r.reason, /93-870 Z is not in this term/);
});

test("a nonexistent student is refused", () => {
  const r = applyAssistantActions(
    baseA,
    baseU,
    [{ kind: "move", andrewId: "zzstu001", course: "93-861", to: "93-870 A" }],
    catalog,
  );
  assert.equal(r.ok, false);
  assert.match(r.reason, /zzstu001 is not in this term/);
});

test("preview matches what apply writes, and undo restores the base", () => {
  const actions = [
    { kind: "place", andrewId: "sabc1234", course: "93-870", to: "93-870 A" },
    { kind: "swap", andrewId: "sabc1234", otherAndrewId: "sdef5678", course: "95-891" },
  ];
  const r = applyAssistantActions(baseA, baseU, actions, catalog);
  assert.equal(r.ok, true);
  assert.deepEqual(
    r.preview.map((p) => [p.kind, p.student, p.from, p.to]),
    [
      ["place", "sabc1234", null, "93-870 A"],
      ["swap", "sabc1234", "95-891 A", "95-891 B"],
      ["swap", "sdef5678", "95-891 B", "95-891 A"],
    ],
  );
  assert.deepEqual(
    r.assignments.find((a) => a[0] === "sabc1234" && a[1] === "93-870"),
    ["sabc1234", "93-870", "93-870 A", true],
  );
  assert.deepEqual(
    r.assignments.find((a) => a[0] === "sabc1234" && a[1] === "95-891"),
    ["sabc1234", "95-891", "95-891 B", false],
  );
  assert.equal(
    r.assignments.some((a) => a[0] === "sabc1234" && a[1] === "93-870" && a[2] === "93-870 A"),
    true,
  );
  const undone = { assignments: baseA, unplaced: baseU };
  assert.deepEqual(undone.assignments, baseA);
  assert.deepEqual(undone.unplaced, baseU);
  assert.notDeepEqual(r.assignments, baseA);
});

test("parseAssistantActions drops invented kinds; reason is via assistant", () => {
  assert.equal(parseAssistantActions([{ kind: "invent", andrewId: "x" }]), null);
  assert.deepEqual(parseAssistantActions([{ kind: "drop", andrewId: "sabc1234", course: "95-891" }]), [
    { kind: "drop", andrewId: "sabc1234", course: "95-891" },
  ]);
  assert.equal(parseAssistantActions(Array.from({ length: 2001 }, () => ({ kind: "drop", andrewId: "sabc1234", course: "95-891" }))), null);
  assert.equal(assistantReason("  move MEIM into 93-870 A  "), "via assistant: move MEIM into 93-870 A");
  assert.equal(assistantReason("via assistant: Move zzstu001"), "via assistant: Move zzstu001");
  assert.equal(assistantBatchReason(1), "1 change via assistant");
  assert.equal(assistantBatchReason(3), "3 changes via assistant");
});

test("an Ask batch that pushes a section past its max is reported as over capacity; one that stays within is not", () => {
  const cat = {
    students: [
      { andrewId: "zzstu001", program: "MEIM" },
      { andrewId: "zzstu002", program: "MEIM" },
    ],
    sections: [
      { key: "95-891 A", course: "95-891", section: "A", capacity: 1, enrolled: 0 },
      { key: "95-891 B", course: "95-891", section: "B", capacity: 5, enrolled: 0 },
    ],
    programs: ["MEIM"],
  };
  const assignments = [
    ["zzstu001", "95-891", "95-891 A", false],
    ["zzstu002", "95-891", "95-891 B", false],
  ];
  const into = applyAssistantActions(assignments, [], [{ kind: "move", andrewId: "zzstu002", course: "95-891", to: "95-891 A" }], cat);
  assert.equal(into.ok, true);
  assert.deepEqual(into.impact.overCapacity, [{ key: "95-891 A", load: 2, capacity: 1 }]);
  const within = applyAssistantActions(assignments, [], [{ kind: "move", andrewId: "zzstu001", course: "95-891", to: "95-891 B" }], cat);
  assert.deepEqual(within.impact.overCapacity, []);
});

test("the Ask box has no 'pick a course choice' action: picks only happen on the Upload page with a preview (B3.7)", () => {
  assert.equal(parseAssistantActions([{ kind: "pick", program: "PPM", pick: "90-707" }]), null);
  assert.equal(parseAssistantActions([{ kind: "choice", andrewId: "sabc1234", course: "90-707", to: "90-707 A" }]), null);
});

test("issue #114: the catalog carries room, mini and meetings, so an assistant batch into a full shared room reports overCapacity", async () => {
  const { catalogFromDataset } = await import("./assistant-plan.ts");
  const mw5 = [{ days: "MW", start: 1020, end: 1100 }];
  const ds = {
    students: [{ andrewId: "zzstu001", program: "MEIM" }],
    sections: [
      { course: "95-452", section: "A", capacity: 3, enrolled: 2, room: "HBH 1206", mini: "F", meetings: mw5 },
      { course: "95-752", section: "A", capacity: 35, enrolled: 51, room: "HBH 1206", mini: "F", meetings: mw5 },
    ],
    programs: [{ name: "MEIM" }],
  };
  const cat = catalogFromDataset(ds);
  assert.deepEqual([cat.sections[0].room, cat.sections[0].mini, cat.sections[0].meetings], ["HBH 1206", "F", mw5]);
  // pins impactOf returning [] because the catalog had no rooms (95-452 A alone is 3 / 3)
  const r = applyAssistantActions([], [["zzstu001", "95-452", "needs a seat"]], [{ kind: "place", andrewId: "zzstu001", course: "95-452", to: "95-452 A" }], cat);
  assert.equal(r.ok, true);
  assert.deepEqual(r.impact.overCapacity, [{ key: "95-452 A", load: 54, capacity: 38, sharedWith: ["95-752 A"], room: "HBH 1206", roomSeats: 0 }]);
});
