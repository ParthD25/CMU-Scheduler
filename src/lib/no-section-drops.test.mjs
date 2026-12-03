import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs"; // assistant-plan imports ./capacity (extensionless)

const { applyAssistantActions } = await import("./assistant-plan.ts");
const { dropRequirementActions, dropRequirementPreview, noSectionAdvice, noSectionGroups } = await import("./no-section-drops.ts");

const catalog = {
  students: [
    { andrewId: "sabc1234", program: "MEIM" },
    { andrewId: "sdef5678", program: "MEIM" },
  ],
  sections: [{ key: "95-891 A", course: "95-891", section: "A", capacity: 40 }],
  programs: ["MEIM"],
};

test("drop requirement removes unplaced no-section rows", () => {
  const unplaced = [
    ["sabc1234", "93-861", "no sections this term"],
    ["sdef5678", "93-861", "no sections this term"],
  ];
  const groups = noSectionGroups(unplaced);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].students.length, 2);
  assert.match(noSectionAdvice("93-861", 2), /Add 93-861 sections/);
  // round 9 wave 2 (QA U7): the file by its plain name, never "S3 export"
  assert.match(noSectionAdvice("93-861", 2), /the course list \(the Student Services Suite file\)/);
  assert.doesNotMatch(noSectionAdvice("93-861", 2), /S3/);
  const actions = dropRequirementActions("93-861", groups[0].students);
  const r = applyAssistantActions([], unplaced, actions, catalog);
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.unplaced.length, 0);
});

test("drop requirement preview lists students and programs", () => {
  const rows = dropRequirementPreview(["sabc1234", "sdef5678"], catalog.students);
  assert.deepEqual(rows, [
    { andrewId: "sabc1234", program: "MEIM", name: "" },
    { andrewId: "sdef5678", program: "MEIM", name: "" },
  ]);
});
