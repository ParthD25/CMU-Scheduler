// node --test src/lib/preferences.test.mjs — 2026-11-20 (the build plan 4): students' preferred courses. The course
// pick (applyPreferences) against the SAME cases as scheduler/preferences.py (tests/fixtures/preference_vectors.json),
// the lock guard, the setting, the dataset check and every sentence the app shows. Synthetic ids only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const P = await import("./preferences.ts");
const { pairOf } = await import("./final-check.ts");

const VECTORS = JSON.parse(readFileSync(new URL("../../tests/fixtures/preference_vectors.json", import.meta.url), "utf8"));

function vectorDataset(c) {
  const base = VECTORS.base;
  return {
    v: 1,
    sections: [...base.sections.map((key) => [key, true]), ...(c.extra_sections ?? [])].map(([key, timed]) => {
      const [course, section] = key.split(" ");
      return { course, section, title: course, units: 12, mini: "F", meetings: timed ? [{ days: "M", start: 540, end: 620 }] : [], capacity: 40, enrolled: 0 };
    }),
    students: base.students.map(([andrewId, program]) => ({ andrewId, program })),
    programs: Object.entries(base.programs).map(([name, coreCourses]) => ({ name, coreCourses, coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" })),
    exemptions: structuredClone(c.exemptions),
    placements: structuredClone(c.placements),
    placementGroups: structuredClone(base.placement_groups),
    preferences: structuredClone(c.preferences),
    ...(c.exempt_rules ? { exemptRules: structuredClone(c.exempt_rules) } : {}),
  };
}

for (const c of VECTORS.cases) {
  test(`shared vector: ${c.name}`, () => {
    const ds = vectorDataset(c);
    const before = structuredClone(ds);
    const locked = new Set(c.locked.map(([a, course]) => pairOf(a, course)));
    const out = P.applyPreferences(ds, { use: c.use, locked });
    assert.deepEqual(out.placements, c.expect_placements);
    assert.deepEqual(ds, before, "the input is never changed");
    if (JSON.stringify(out.placements) === JSON.stringify(before.placements)) assert.equal(out, ds, "nothing changed: the same object");
    assert.deepEqual(P.wishedSections(ds), c.expect_wishes);
  });
}

test("no preferences, or the setting off: the same object", () => {
  const ds = vectorDataset(VECTORS.cases[1]);
  assert.equal(P.applyPreferences(ds, { use: false, locked: new Set() }), ds);
  const none = { ...ds, preferences: undefined };
  assert.equal(P.applyPreferences(none, { use: true, locked: new Set() }), none);
  const empty = { ...ds, preferences: {} };
  assert.equal(P.applyPreferences(empty, { use: true, locked: new Set() }), empty);
});

test("lockedPairsOf: the head's locked pairs, none when locks are not kept or there is no head", () => {
  const head = { assignments: [["s1", "90-711", "90-711 A", true], ["s2", "90-707", "90-707 A", false]] };
  assert.deepEqual([...P.lockedPairsOf(head, true)], [pairOf("s1", "90-711")]);
  assert.equal(P.lockedPairsOf(head, false).size, 0);
  assert.equal(P.lockedPairsOf(null, true).size, 0);
});

test("preferencesSettingOf: only an explicit true is on", () => {
  assert.equal(P.preferencesSettingOf({ settingsDefaults: {} }), false);
  assert.equal(P.preferencesSettingOf({}), false);
  assert.equal(P.preferencesSettingOf(null), false);
  assert.equal(P.preferencesSettingOf({ settingsDefaults: { usePreferences: false } }), false);
  assert.equal(P.preferencesSettingOf({ settingsDefaults: { usePreferences: true } }), true);
});

test("cleanPreferences accepts a course or a section and refuses anything else", () => {
  assert.deepEqual(P.cleanPreferences({ s1: ["90-707", "90-711 B"], s2: [] }), { s1: ["90-707", "90-711 B"] });
  assert.throws(() => P.cleanPreferences({ s1: ["90707B"] }));
  assert.throws(() => P.cleanPreferences({ s1: ["90-707 b"] }));
  assert.throws(() => P.cleanPreferences({ s1: Array(13).fill("90-707") }));
  assert.throws(() => P.cleanPreferences({ s1: [`90-707 ${"B".repeat(40)}`] }));
  assert.throws(() => P.cleanPreferences({ s1: "90-707" }));
  assert.throws(() => P.cleanPreferences(["s1"]));
  assert.throws(() => P.cleanPreferences(null));
});

test("preferenceStatus and the Review line", () => {
  const ds = vectorDataset(VECTORS.cases[0]);
  const rows = [["s1", "90-711", "90-711 A", false], ["s9", "94-700", "94-700 A", false]];
  const st = (aid, v, used = true) => P.preferenceStatus(ds, aid, v, rows, used);
  assert.equal(st("s1", "90-707", false).status, "off");
  assert.equal(st("s1", "90-711").status, "met");
  assert.equal(st("s1", "90-711 A").status, "met");
  assert.equal(st("s1", "90-711 B").status, "other_section");
  assert.equal(st("s1", "90-707").status, "other_course");
  assert.equal(st("s7", "90-707").status, "not_a_choice");
  assert.equal(st("s8", "90-709").status, "not_offered");
  assert.equal(P.reviewLine("90-707", st("s1", "90-707", false)), "Prefers 90-707. The build does not use preferences (Build page, 2. Policies).");
  assert.equal(P.reviewLine("90-711", st("s1", "90-711")), "Prefers 90-711. Has it.");
  assert.equal(
    P.reviewLine("90-711 B", st("s1", "90-711 B")),
    "Prefers 90-711 B. In 90-711 A: the preferred section had no seat, did not fit the week, or would have made the sections uneven.",
  );
  assert.equal(
    P.reviewLine("90-707", st("s1", "90-707")),
    "Prefers 90-707. Not used: an exemption, a placement, an answer on Upload or a locked row decides this requirement.",
  );
  assert.equal(P.reviewLine("90-707", st("s7", "90-707")), "Prefers 90-707. Not used: MS-DA has no choice that includes 90-707.");
  assert.equal(P.reviewLine("90-709", st("s8", "90-709")), "Prefers 90-709. Not used: 90-709 has no sections this term.");
});

test("preferenceStatus: a student the build left unplaced is not blamed on an exemption or a placement", () => {
  const ds = vectorDataset(VECTORS.cases[0]);
  const rows = [["s1", "90-711", "90-711 A", false]];
  const st = (aid, v, d = ds) => P.preferenceStatus(d, aid, v, rows, true);
  // s2 holds no Statistics course and no 94-700 row, and is exempt from neither
  assert.equal(st("s2", "90-707").status, "not_placed");
  assert.equal(st("s2", "94-700 B").status, "not_placed");
  assert.equal(P.reviewLine("90-707", st("s2", "90-707")), "Prefers 90-707. Not placed in this requirement: see Needs attention.");
  // another course of the requirement held: still other_course
  assert.equal(st("s1", "90-707").status, "other_course");
  // exempt from the requirement: the exemption decides, not "not placed"
  const exempt = { ...ds, exemptions: { s2: ["90-777", "94-700"] } };
  assert.equal(st("s2", "90-707", exempt).status, "other_course");
  assert.equal(st("s2", "94-700 B", exempt).status, "other_course");
});

test("preferenceStatus: a first-only 'remaining' student left unplaced is not_placed, not other_course", () => {
  // 2026-11-20 (the owner): under the first-only rule a student exempt from the named course moves UP to a remaining
  // one: they are NOT waived. groupState needs the student's program and exemptRules to read "remaining"; the Review
  // view omitted both, so it read "exempt" and hid an unplaced student behind "other_course" (the part-2 bug)
  const base = vectorDataset(VECTORS.cases[0]);
  const rows = [["s1", "90-711", "90-711 A", false]]; // s2 (MSPPM) holds no Statistics course
  // the saved answer is per program AND cell (the stats cell's exact course list)
  const firstOnly = { ...base, exemptions: { s2: ["90-707"] }, exemptRules: { "MSPPM|90-707;90-711;90-777": "first_only" } };
  assert.equal(P.preferenceStatus(firstOnly, "s2", "90-711", rows, true).status, "not_placed");
  assert.equal(
    P.reviewLine("90-711", P.preferenceStatus(firstOnly, "s2", "90-711", rows, true)),
    "Prefers 90-711. Not placed in this requirement: see Needs attention.",
  );
  // the whole-requirement rule really waives it: then the exemption decides and the line is other_course
  const whole = { ...base, exemptions: { s2: ["90-707"] }, exemptRules: { "MSPPM|90-707;90-711;90-777": "whole" } };
  assert.equal(P.preferenceStatus(whole, "s2", "90-711", rows, true).status, "other_course");
  // an answer saved for another cell of the program (econ) does not decide the stats cell: it reads as the whole rule
  const otherCell = { ...base, exemptions: { s2: ["90-707"] }, exemptRules: { "MSPPM|90-710;90-709": "first_only" } };
  assert.equal(P.preferenceStatus(otherCell, "s2", "90-711", rows, true).status, "other_course");
});

test("review (2026-11-21): a first-only student the build moved to another remaining course is told why", () => {
  // the engine tries the preferred course first while it has a seat (engine._preferred); s2 prefers 90-777 but holds
  // 90-711 A: 90-777 had no seat left or no section that fit the week, not "an exemption decides"
  const base = vectorDataset(VECTORS.cases[0]);
  const rows = [["s2", "90-711", "90-711 A", false]];
  const firstOnly = { ...base, exemptions: { s2: ["90-707"] }, exemptRules: { "MSPPM|90-707;90-711;90-777": "first_only" } };
  const st = P.preferenceStatus(firstOnly, "s2", "90-777", rows, true);
  assert.deepEqual([st.status, st.has], ["other_remaining", "90-711 A"]);
  assert.equal(P.reviewLine("90-777", st), "Prefers 90-777. In 90-711 A: 90-777 had no seat left or no section that fit the week.");
  // a preference for the exempt course itself: the exemption decides
  assert.equal(P.preferenceStatus(firstOnly, "s2", "90-707", rows, true).status, "other_course");
  // under the whole-requirement answer the student holds no stats course: the exemption decides
  const whole = { ...firstOnly, exemptRules: { "MSPPM|90-707;90-711;90-777": "whole" } };
  assert.equal(P.preferenceStatus(whole, "s2", "90-777", [], true).status, "other_course");
});

test("the Build page's policy words", () => {
  assert.equal(P.POLICY_LABEL, "Use students' preferred courses when nothing else decides");
  assert.deepEqual(P.policyWords(false, 0), [
    "Off. Preferences are read and shown, but the build does not use them. Turn this on once the program office confirms the rule.",
    "No preferences are on file for this term.",
  ]);
  assert.deepEqual(P.policyWords(true, 1), [
    "On. A preference picks the course of an either-or requirement only when nothing else decides it: no exemption, no placement and no answer on Upload. For a student moved off a course they are exempt from (Just the named course), the build tries the preferred course first while it has a seat, then spreads them evenly. A preferred section is used when it has a seat, fits the student's week and keeps the sections even.",
    "1 preference is on file for this term.",
  ]);
  assert.equal(P.policyWords(true, 7)[1], "7 preferences are on file for this term.");
  assert.equal(P.policyWords(false, 2, true)[2], "This term is closed: the setting is not saved.");
  assert.equal(P.PREFERENCES_CHANGED, "The setting for students' preferred courses changed. Build again.");
});

test("Upload's words: the headline, a tab not read and each note", () => {
  assert.equal(P.uploadHeadline(5, 2, ["Statistics preferences", "90711 preferences"]), "Preferences: 5 read from Statistics preferences, 90711 preferences. 2 can be used; 3 are not used.");
  assert.equal(P.uploadHeadline(2, 1, ["Prefs"]), "Preferences: 2 read from Prefs. 1 can be used; 1 is not used.");
  assert.equal(P.UPLOAD_OFF_LINE, "The build uses them only when the Build page's policy is on (2. Policies).");
  assert.equal(
    P.tabNotRead("Preferences (old)"),
    "Preferences (old) was not read. A preferences tab needs an Andrew ID column and a Preference column (a course such as 90-707, or a section such as 90-707 A).",
  );
  const n = (why, extra = {}) => ({ andrewId: "test004", sheet: "Statistics preferences", row: 3, value: "90-711", label: "Statistics", why, ...extra });
  const lead = "test004: Statistics preferences row 3 prefers 90-711. ";
  const want = {
    used: "Can be used.",
    if_moved: 'The student is exempt from another course of Statistics. Used only if that requirement\'s answer on the Build page is "Just the named course".',
    unknown_student: "test004 is not on the Students tab.",
    unreadable: "We cannot read this cell as a course or a section.",
    is_exempt_word: "A preference cannot be an exemption. Put exemptions on the exemptions tab.",
    other_course: "90-711 is not one of the courses for Statistics.",
    exempt: "The student is exempt from Statistics. The exemption stands; the preference is not used.",
    placed: "90711 exemptions row 3 places the student in 90-707. The placement stands; the preference is not used.",
    asked: "Upload asks about this student's Statistics cells first. Your answer stands; the preference is not used.",
    no_choice: "90-711 is the only course for this requirement, so there is nothing to choose. Name a section to prefer one.",
    no_section: "90-711 is not a section on the courses tab.",
    two_values: "The student has a different preference for Statistics on row 8. Neither is used.",
    too_many: "The student has more than 12 preferences. The rest are not used.",
  };
  for (const [why, words] of Object.entries(want)) {
    assert.equal(P.noteWords(n(why, { where: "90711 exemptions row 3", placed: "90-707", otherRow: 8 })), lead + words, why);
  }
  assert.equal(P.noteWords(n("unreadable", { value: "" })), "test004: Statistics preferences row 3. We cannot read this cell as a course or a section.");
  assert.equal(P.ifMovedLine(1), '1 of them is for a student marked exempt from another course of the requirement: used only if that requirement\'s answer on the Build page is "Just the named course".');
  assert.match(P.ifMovedLine(2), /^2 of them are for a student/);
});

test("a missed preferred section names a lock, a Z section or a class with no time", () => {
  const ds = vectorDataset({ ...VECTORS.cases[0], extra_sections: [["90-711 Z1", true], ["90-711 C", false]] });
  const st = (v, locked = false, placeTba = true) => P.preferenceStatus(ds, "s1", v, [["s1", "90-711", "90-711 A", locked]], true, placeTba);
  assert.equal(P.reviewLine("90-711 B", st("90-711 B", true)), "Prefers 90-711 B. In 90-711 A: that row is locked.");
  assert.equal(P.reviewLine("90-711 Z1", st("90-711 Z1")), "Prefers 90-711 Z1. In 90-711 A: the build does not place students in 90-711 Z1.");
  assert.equal(P.reviewLine("90-711 C", st("90-711 C", false, false)), "Prefers 90-711 C. In 90-711 A: the build does not place students in 90-711 C.");
  assert.equal(
    P.reviewLine("90-711 C", st("90-711 C")),
    "Prefers 90-711 C. In 90-711 A: the preferred section had no seat, did not fit the week, or would have made the sections uneven.",
  );
});

test("two_values names the other row's tab when it is another tab", () => {
  const base = { andrewId: "s1", sheet: "Statistics preferences", row: 3, value: "90-707", label: "Statistics", why: "two_values", otherRow: 9 };
  assert.equal(P.noteWhy({ ...base, otherSheet: "Preferences" }), "The student has a different preference for Statistics on Preferences row 9. Neither is used.");
  assert.equal(P.noteWhy({ ...base, otherSheet: "Statistics preferences" }), "The student has a different preference for Statistics on row 9. Neither is used.");
  assert.deepEqual(P.cleanNotes([{ ...base, otherSheet: "Preferences" }])[0].otherSheet, "Preferences");
});

test("cleanNotes keeps well-formed notes only", () => {
  const notes = P.cleanNotes([{ andrewId: "a", sheet: "S", row: 2, why: "used", value: "90-707", label: "L", otherRow: 4 }, { sheet: "S" }, null]);
  assert.deepEqual(notes, [{ andrewId: "a", sheet: "S", row: 2, why: "used", value: "90-707", label: "L", otherRow: 4 }]);
  assert.deepEqual(P.cleanNotes("nope"), []);
});

test("no word the app shows has an em dash", () => {
  const words = [
    P.POLICY_LABEL, ...P.policyWords(true, 2, true), ...P.policyWords(false, 0), P.uploadHeadline(1, 1, ["x"]), P.UPLOAD_OFF_LINE, P.UPLOAD_RELOAD_LINE,
    P.storedHeadline(3), P.tabNotRead("x"), P.PREFERENCES_CHANGED,
    P.ifMovedLine(1), P.ifMovedLine(2),
    ...["used", "if_moved", "unknown_student", "unreadable", "is_exempt_word", "other_course", "exempt", "placed", "asked", "no_choice", "no_section", "two_values", "too_many"].map((why) =>
      P.noteWords({ andrewId: "a", sheet: "s", row: 1, value: "90-707", label: "L", why, where: "w", placed: "p", otherRow: 2 })),
    ...["off", "met", "other_section", "other_course", "other_remaining", "not_placed", "not_a_choice", "not_offered"].map((status) => P.reviewLine("90-707", { status, has: "90-707 A", course: "90-707", program: "P" })),
    P.reviewLine("90-707 B", { status: "other_section", has: "90-707 A", course: "90-707", program: "P", locked: true }),
    P.reviewLine("90-707 Z", { status: "other_section", has: "90-707 A", course: "90-707", program: "P", unfillable: true }),
  ];
  for (const w of words) assert.ok(!w.includes("—"), w);
});
