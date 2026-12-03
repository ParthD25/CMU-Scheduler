import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyChoices,
  cleanItems,
  CURRICULUM_ON_FILE,
  curriculumChoicesOnFile,
  describeSource,
  groupSameChoice,
  pendingHeadline,
  pendingItems,
} from "./choices.ts";

const item = (program, courses, extra = {}) => ({
  id: `${program}|${[...courses].sort().join("+")}`,
  program,
  courses,
  options: courses.map((course) => ({ course, title: "" })),
  sources: [{ file: "Curriculum map", sheet: "Sheet1", rows: [14], label: "x" }],
  ...extra,
});
// 2026-11-21: an override, as the server saves one from then on (`override: true`); `retiredDecision` is one saved under
// the old "which default" question (no mark), which never applies
const decision = (it, pick) => ({
  itemId: it.id, program: it.program, courses: it.courses, pick, decidedBy: "erin@andrew.cmu.edu", decidedAt: "2026-10-19T12:00:00Z", scope: "item", override: true,
});
const retiredDecision = (it, pick) => {
  const old = decision(it, pick);
  delete old.override;
  return old;
};
const dataset = () => ({
  v: 1,
  sections: [],
  students: [
    { andrewId: "zzstu001", program: "MS-DA" },
    { andrewId: "zzstu002", program: "MS-DA" },
    { andrewId: "zzstu003", program: "MS-DA" },
    { andrewId: "zzstu004", program: "BIDA" },
  ],
  programs: [
    { name: "MS-DA", coreCourses: ["95-703", "90-819", "95-888"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" },
    { name: "BIDA", coreCourses: ["95-703", "90-819", "95-888"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" },
  ],
  exemptions: { zzstu002: ["90-819"] },
  placements: { zzstu003: { da_hca_python: "95-888" } },
  placementGroups: [{ id: "da_hca_python", courses: ["90-819", "95-888"], programs: ["MS-DA"] }],
});

test("every undecided item is pending; a decision resolves only its own item", () => {
  const a = item("MS-DA", ["90-819", "95-888"]);
  const b = item("BIDA", ["90-819", "95-888"]);
  assert.equal(pendingItems([a, b], []).length, 2);
  assert.deepEqual(pendingItems([a, b], [decision(a, "90-819")]).map((i) => i.id), [b.id]);
  assert.equal(pendingItems([a, b], [decision(a, "90-819"), decision(b, "95-888")]).length, 0);
  assert.equal(pendingItems([a], [decision(a, "99-999")]).length, 1, "a stale pick does not count");
});

test("headline names the first-course default, not a block (2026-11-20: no 'which default' question)", () => {
  assert.equal(pendingHeadline(0), "");
  assert.equal(pendingHeadline(1), "1 either-or course takes the first course by default");
  assert.equal(pendingHeadline(24), "24 either-or courses take the first course by default");
  assert.equal(pendingHeadline(0), "");
  // review (2026-11-21, round 4): only the choices that do take a first course are counted as taking it; the ones a
  // build gives none, and the ones not known yet, are counted apart (each says on its own line what it takes)
  assert.equal(pendingHeadline(14, 2), "14 either-or courses take the first course by default; 2 more have no default");
  assert.equal(pendingHeadline(1, 1), "1 either-or course takes the first course by default; 1 more has no default");
  assert.equal(pendingHeadline(0, 1), "1 either-or course has no default");
  assert.equal(pendingHeadline(0, 3), "3 either-or courses have no default");
  assert.equal(pendingHeadline(14, 0, 1), "14 either-or courses take the first course by default; 1 more is not checked yet");
  assert.equal(pendingHeadline(0, 0, 2), "2 either-or courses are not checked yet");
  assert.equal(pendingHeadline(14, 2, 3), "14 either-or courses take the first course by default; 2 more have no default; 3 more are not checked yet");
  assert.equal(pendingHeadline(0, 0, 0), "");
});

test("the same choice in several programs groups together for one pick", () => {
  const items = [item("MS-DA", ["90-819", "95-888"]), item("HCA", ["95-888", "90-819"]), item("BIDA", ["95-866", "95-819"])];
  const groups = groupSameChoice(items);
  assert.equal(groups.length, 2);
  assert.equal(groups.find((g) => g.key === "90-819+95-888").items.length, 2);
});

test("source line names the file and row", () => {
  assert.equal(describeSource({ file: "Curriculum map", sheet: "Sheet1", rows: [14], label: "" }), "Curriculum map · row 14");
  assert.equal(
    describeSource({ file: "Conflict Sheets", sheet: "DA", rows: [5, 4], label: "" }),
    "Conflict Sheets · DA tab · rows 4–5",
  );
});

test("a pick becomes the placement of students with no exam result or exemption; the dataset is not mutated", () => {
  const ds = dataset();
  const it = item("MS-DA", ["90-819", "95-888"]);
  const out = applyChoices(ds, [it], [decision(it, "90-819")]);
  assert.equal(out.placements.zzstu001.da_hca_python, "90-819");
  assert.equal(out.placements.zzstu002, undefined, "exempt student is left alone");
  assert.equal(out.placements.zzstu003.da_hca_python, "95-888", "an exam placement on file is never overridden");
  assert.equal(out.placements.zzstu004, undefined, "other programs are untouched");
  assert.equal(ds.placements.zzstu001, undefined);
});

test("undecided items change nothing; a missing group is created for the program", () => {
  const ds = dataset();
  const it = item("BIDA", ["95-866", "95-819"]);
  assert.equal(applyChoices(ds, [it], []), ds);
  const out = applyChoices(ds, [it], [decision(it, "95-866")]);
  assert.ok(out.placementGroups.some((g) => g.courses.join() === "95-866,95-819" && g.programs.includes("BIDA")));
  assert.ok(out.programs.find((p) => p.name === "BIDA").coreCourses.includes("95-866"));
  assert.equal(out.placements.zzstu004[out.placementGroups.at(-1).id], "95-866");
});

test("review: a pick goes to the program's own group when another program lists the same courses in another order", () => {
  const ds = dataset();
  // MS-DA's own cell lists 95-888 first; BIDA's group with the same courses comes first in the list
  ds.placementGroups = [
    { id: "bida_python", courses: ["90-819", "95-888"], programs: ["BIDA"] },
    { id: "msda_python", courses: ["95-888", "90-819"], programs: ["MS-DA"] },
  ];
  ds.placements = {};
  const it = item("MS-DA", ["95-888", "90-819"]);
  const out = applyChoices(ds, [it], [decision(it, "ANY")]);
  assert.deepEqual(out.placementGroups.map((g) => [g.id, g.programs]), [["bida_python", ["BIDA"]], ["msda_python", ["MS-DA"]]], "MS-DA is never added to BIDA's group");
  assert.equal(out.placements.zzstu001.msda_python, "ANY");
  assert.equal(out.placements.zzstu001.bida_python, undefined);
});

test("review (2026-11-21): a pick on a choice that overlaps another group of the program never gives it a second group", async () => {
  await import("./ts-resolve.mjs"); // final-check.ts imports ./choices without an extension
  const { requirementsOf } = await import("./final-check.ts");
  // MSISPM's own cell is (90-711; 90-777); a Conflict Sheets OR on its tab listed 90-707 too, which the convert left out
  // for MSISPM (school_bundle._groups_from_choices). A pick saved on that choice before (it was offered until then)
  // would add MSISPM to MSPPM's group, or give it a new one: two courses of one cell
  const ds = {
    ...dataset(),
    students: [{ andrewId: "i1", program: "MSISPM" }, { andrewId: "p1", program: "MSPPM" }],
    programs: [
      { name: "MSISPM", coreCourses: ["90-711", "90-777", "90-812", "95-888"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" },
      { name: "MSPPM", coreCourses: ["90-707", "90-711", "90-777"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" },
    ],
    exemptions: {},
    placements: {},
    placementGroups: [
      { id: "choice_MSPPM_0", courses: ["90-707", "90-711", "90-777"], programs: ["MSPPM"] },
      { id: "choice_MSISPM_1", courses: ["90-711", "90-777"], programs: ["MSISPM"] },
      { id: "choice_MSISPM_2", courses: ["90-812", "95-888"], programs: ["MSISPM"] },
    ],
  };
  const stale = item("MSISPM", ["90-707", "90-711", "90-777"]); // another program (MSPPM) has a group of these courses
  const wider = item("MSISPM", ["90-812", "95-888", "90-819"]); // no group of these courses at all
  for (const [it, pick] of [[stale, "90-707"], [stale, FILL_BY_SEATS], [stale, "90-777"], [wider, "90-819"], [wider, FILL_BY_SEATS]]) {
    const out = applyChoices(ds, [it], [decision(it, pick)]);
    assert.deepEqual(out.placementGroups, ds.placementGroups, `${it.id} ${pick}: no group gains MSISPM, none is made`);
    assert.deepEqual(out.programs, ds.programs, `${it.id} ${pick}: no course is added to MSISPM`);
    assert.deepEqual(out.placements.i1 ?? {}, {}, `${it.id} ${pick}: nothing is written for MSISPM's students`);
    // one requirement per cell: each undecided cell takes its own first course
    assert.deepEqual(requirementsOf(out, "i1", "MSISPM").groups.map((g) => g.courses), [["90-711", "90-777"], ["90-812", "95-888"]]);
  }
  // the program's own choice, and MSPPM's on the same courses as the stale one, still apply
  const own = item("MSISPM", ["90-711", "90-777"]);
  assert.equal(applyChoices(ds, [own], [decision(own, "90-777")]).placements.i1.choice_MSISPM_1, "90-777");
  const msppm = item("MSPPM", ["90-707", "90-711", "90-777"]);
  assert.equal(applyChoices(ds, [msppm], [decision(msppm, FILL_BY_SEATS)]).placements.p1.choice_MSPPM_0, FILL_BY_SEATS);
});

test("cleanItems accepts Convert output and rejects malformed items", () => {
  const it = item("MS-DA", ["90-819", "95-888"]);
  assert.equal(cleanItems([it]).length, 1);
  assert.equal(cleanItems([{ ...it, id: "x" }]), null);
  assert.equal(cleanItems([{ ...it, courses: ["90-819"] }]), null);
  assert.equal(cleanItems([{ ...it, courses: ["90-819", "not a course"] }]), null);
  assert.equal(cleanItems([it, it]), null);
  assert.equal(cleanItems("nope"), null);
});

test("round 7 (review of PR 170): cleanItems cuts a title, a file, a sheet and a label before an emoji, never inside it", async () => {
  const { cutWhole } = await import("./choices.ts");
  const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  // cutWhole: at most `max` UTF-16 units, one less when the cut falls between an emoji's two halves
  assert.deepEqual([cutWhole("abc", 3), cutWhole("abcd", 3), cutWhole("ab😀", 3), cutWhole("ab😀", 4), cutWhole("a😀b", 3), cutWhole("", 0)], ["abc", "abc", "ab", "ab😀", "a😀", ""]);
  // each text one unit past its most, its last character an emoji (two units): stored up to it (a cut by unit kept
  // its first half, which Firestore stores as U+FFFD)
  const it = item("MS-DA", ["90-819", "95-888"], {
    options: [{ course: "90-819", title: `${"t".repeat(119)}😀` }, { course: "95-888", title: `${"u".repeat(118)}😀` }],
    sources: [{ file: `${"f".repeat(39)}😀`, sheet: `${"s".repeat(59)}😀`, rows: [3], label: `${"l".repeat(159)}😀` }],
  });
  const [kept] = cleanItems([it]);
  assert.deepEqual(
    [kept.options[0].title, kept.options[1].title, kept.sources[0].file, kept.sources[0].sheet, kept.sources[0].label],
    ["t".repeat(119), `${"u".repeat(118)}😀`, "f".repeat(39), "s".repeat(59), "l".repeat(159)],
  );
  const texts = [kept.id, kept.program, ...kept.courses, ...kept.options.flatMap((o) => [o.course, o.title]), ...kept.sources.flatMap((s) => [s.file, s.sheet, s.label])];
  assert.equal(texts.filter((t) => LONE.test(t)).length, 0, "no half of an emoji anywhere");
});

// ---------- P0-2 / B3: either (fill by seats), neither, seats left, reopened picks ----------
const { FILL_BY_SEATS, NEITHER, choiceImpact, cleanOrigin, decisionApplies, groupImpact, originLine, overSeatsWarning, pickLabel, reopenReason, reopenedItems, seatsLeftFor } =
  await import("./choices.ts");

const seatsDataset = () => ({
  v: 1,
  sections: [
    { course: "90-707", section: "A", title: "", units: 12, mini: "F", meetings: [], capacity: 30, enrolled: 25 },
    { course: "90-707", section: "B", title: "", units: 12, mini: "F", meetings: [], capacity: 30, enrolled: 28 },
    { course: "90-711", section: "A", title: "", units: 12, mini: "F", meetings: [], capacity: 60, enrolled: 10 },
    { course: "90-777", section: "A", title: "", units: 12, mini: "F", meetings: [], capacity: 0, enrolled: 0 },
  ],
  students: [
    { andrewId: "zzstu001", program: "PPM" },
    { andrewId: "zzstu002", program: "PPM" },
    { andrewId: "zzstu003", program: "PPM" },
    { andrewId: "zzstu004", program: "MS-DA" },
  ],
  programs: [{ name: "PPM", coreCourses: ["90-707", "90-711"], coreUnitTarget: 12, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
  exemptions: { zzstu003: ["90-711"] },
  placements: { zzstu002: { stats: "90-711" } },
  placementGroups: [{ id: "stats", courses: ["90-707", "90-711"], programs: ["PPM"] }],
});

test("choiceImpact: students a pick affects and seats left per option (max unknown = null)", () => {
  const it = item("PPM", ["90-707", "90-711"]);
  const impact = choiceImpact(seatsDataset(), it);
  assert.equal(impact.affected, 1); // zzstu002 has an exam placement, zzstu003 an exemption, zzstu004 is MS-DA
  assert.deepEqual(impact.options, [
    { course: "90-707", seatsLeft: 7, sections: 2 },
    { course: "90-711", seatsLeft: 50, sections: 1 },
  ]);
  assert.deepEqual(seatsLeftFor(seatsDataset().sections, "90-777"), { seatsLeft: null, sections: 1 });
  assert.deepEqual(seatsLeftFor(seatsDataset().sections, "95-888"), { seatsLeft: null, sections: 0 });
  assert.equal(choiceImpact(null, it), null);
  assert.equal(groupImpact(seatsDataset(), [it, item("MS-DA", ["90-707", "90-711"])]).affected, 2);
});

test("a pick that needs more seats than are left asks first; either/neither and unknown maxes never do", () => {
  assert.match(overSeatsWarning("90-707", 12, 7), /7 seats left.*12 students.*5 of them over the max/s);
  assert.equal(overSeatsWarning("90-707", 5, 7), "");
  assert.equal(overSeatsWarning("90-707", 12, null), "");
  assert.equal(overSeatsWarning(FILL_BY_SEATS, 12, 0), "");
  assert.equal(pickLabel(FILL_BY_SEATS), "Either: fill by seats");
  assert.equal(pickLabel(NEITHER), "Neither: no sections this term");
  assert.equal(pickLabel("90-707"), "90-707");
});

test("either and neither count as decided; an option that lost its sections reopens the item", () => {
  const it = item("PPM", ["90-707", "90-711"]);
  const either = decision(it, FILL_BY_SEATS);
  assert.ok(decisionApplies(it, either));
  assert.deepEqual(pendingItems([it], [either]), []);
  const noneOffered = item("PPM", ["90-707", "90-711"], {
    options: [{ course: "90-707", title: "", available: false }, { course: "90-711", title: "", available: false }],
  });
  assert.ok(!decisionApplies(noneOffered, either)); // nothing to fill
  assert.ok(decisionApplies(noneOffered, decision(noneOffered, NEITHER)));
  assert.ok(!decisionApplies(it, decision(it, NEITHER))); // sections exist: "neither" is not an answer
  const lost = item("PPM", ["90-707", "90-711"], {
    options: [{ course: "90-707", title: "", available: false }, { course: "90-711", title: "", available: true }],
  });
  const picked707 = decision(lost, "90-707");
  assert.deepEqual(pendingItems([lost], [picked707]).map((i) => i.id), [lost.id]);
  assert.deepEqual(reopenedItems([lost], [picked707]).map((i) => i.id), [lost.id]);
  assert.match(reopenReason(lost, picked707), /90-707.*no sections this term/);
  // review (2026-11-21): nothing waits on a reopened pick: the first course is used unless Erin picks again
  assert.match(reopenReason(lost, picked707), /; the first course is used unless you pick again\.$/);
  assert.deepEqual(pendingItems([lost], [decision(lost, "90-711")]), []);
  assert.deepEqual(pendingItems([lost], [either]), []); // one option still offered
});

test("applyChoices writes either/neither as the placement and lists every alternative as a core", () => {
  const it = item("PPM", ["90-707", "90-711"]);
  const ds = seatsDataset();
  ds.programs[0].coreCourses = ["95-703"]; // the choice came from the Conflict Sheets only
  const out = applyChoices(ds, [it], [decision(it, FILL_BY_SEATS)]);
  const gid = out.placementGroups.find((g) => g.courses.includes("90-707")).id;
  assert.equal(out.placements.zzstu001[gid], FILL_BY_SEATS);
  assert.equal(out.placements.zzstu002.stats, "90-711"); // exam placement kept
  assert.ok(!out.placements.zzstu003?.[gid]); // exempt
  assert.deepEqual(out.programs[0].coreCourses, ["95-703", "90-707", "90-711"]);
  assert.equal(applyChoices(ds, [it], []), ds);
});

test("cleanItems keeps the availability flag Convert sets", () => {
  const raw = [{ ...item("PPM", ["90-707", "90-711"]), options: [{ course: "90-707", title: "Stats", available: false }, { course: "90-711", title: "" }] }];
  const [cleaned] = cleanItems(raw);
  assert.deepEqual(cleaned.options, [{ course: "90-707", title: "Stats", available: false }, { course: "90-711", title: "" }]);
});

// ---------- round 3: the live "max unknown" / "fill by seats changed nothing" findings ----------
/** Shaped like the checked dataset of Erin's files after the API's camelKeys: sections carry course + capacity,
 *  placements carry the Master's exam results under the placement-group id. */
const realShaped = (placementKey = "ppm_stats") => ({
  v: 1,
  sections: [
    { course: "90-707", section: "A", title: "Statistical Reasoning", units: 12, mini: "F", meetings: [], capacity: 63, enrolled: 2, room: "HBH 1002" },
    { course: "90-707", section: "B", title: "Statistical Reasoning", units: 12, mini: "F", meetings: [], capacity: 48, enrolled: 4, room: "HBH 1005" },
    { course: "90-711", section: "A", title: "Empirical Methods", units: 12, mini: "F", meetings: [], capacity: 63, enrolled: 0 },
    { course: "90-777", section: "A1", title: "Intermediate Statistics", units: 6, mini: "1", meetings: [], capacity: 50, enrolled: 0 },
  ],
  students: [
    { andrewId: "s0000001", program: "MSPPM", name: "" },
    { andrewId: "s0000002", program: "MSPPM", name: "" },
    { andrewId: "s0000003", program: "MSPPM", name: "" },
    { andrewId: "s0000004", program: "MAM", name: "" },
  ],
  programs: [
    { name: "MSPPM", coreCourses: ["90-710", "90-709", "90-707", "90-711", "90-777"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" },
    { name: "MAM", coreCourses: ["90-707", "90-711", "90-777"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" },
  ],
  exemptions: { s0000003: ["90-707", "90-711", "90-777"] },
  placements: { s0000001: { [placementKey]: "90-711" } },
  placementGroups: [{ id: "ppm_stats", courses: ["90-707", "90-711", "90-777"], programs: ["MSPPM", "MAM"] }],
});

test("seats left come from the dataset's sections by course number (never 'max unknown' when a max is on file)", () => {
  const it = item("MSPPM", ["90-707", "90-711", "90-777"]);
  const impact = choiceImpact(realShaped(), it);
  assert.deepEqual(impact.options, [
    { course: "90-707", seatsLeft: 61 + 44, sections: 2 },
    { course: "90-711", seatsLeft: 63, sections: 1 },
    { course: "90-777", seatsLeft: 50, sections: 1 },
  ]);
  assert.equal(impact.affected, 1); // s0000001 has an exam placement, s0000003 is exempt
  assert.deepEqual(seatsLeftFor(realShaped().sections, "95-888"), { seatsLeft: null, sections: 0 });
});

test("an exam placement stored under the camel-cased group id (older datasets) still counts and is never overridden", () => {
  const it = item("MSPPM", ["90-707", "90-711", "90-777"]);
  const legacy = realShaped("ppmStats");
  assert.equal(choiceImpact(legacy, it).affected, 1);
  const out = applyChoices(legacy, [it], [decision(it, "90-707")]);
  assert.deepEqual(out.placements.s0000001, { ppmStats: "90-711" }); // kept, no second key for the same group
  assert.equal(out.placements.s0000002.ppm_stats, "90-707");
  assert.ok(!out.placements.s0000003);
  // the current wire format: the same, with the snake_case id
  const now = applyChoices(realShaped(), [it], [decision(it, FILL_BY_SEATS)]);
  assert.deepEqual(now.placements.s0000001, { ppm_stats: "90-711" });
  assert.equal(now.placements.s0000002.ppm_stats, FILL_BY_SEATS);
});

test("originLine and cleanOrigin: where the choices came from", () => {
  assert.equal(
    originLine(14, { curriculumRows: 24, orBlocks: 9 }),
    "14 choices come from 24 curriculum rows and 9 Conflict Sheets OR blocks; the same choice on several rows or in both files is listed once.",
  );
  assert.equal(originLine(1, { curriculumRows: 1, orBlocks: 0 }), "1 choice comes from 1 curriculum row; the same choice on several rows or in both files is listed once.");
  assert.equal(originLine(3, null), "");
  assert.deepEqual(cleanOrigin({ curriculumRows: 24, orBlocks: 9, x: 1 }), { curriculumRows: 24, orBlocks: 9 });
  assert.equal(cleanOrigin({ curriculumRows: -1, orBlocks: "9" }), null);
  assert.equal(cleanOrigin("nope"), null);
});

test("seatsLabel: a course with no section says so at once, before the seats are read (round 8.1, B3)", async () => {
  const { seatsLabel, notOfferedTitle } = await import("./choices.ts");
  assert.equal(seatsLabel(undefined, false, false), "no sections this term"); // not "checking seats…"
  assert.equal(seatsLabel(12, false, true), "no sections this term");
  assert.equal(seatsLabel(undefined, true, false), "checking seats…");
  assert.equal(seatsLabel(null, true, true), "max unknown");
  assert.equal(seatsLabel(1, true, true), "1 seat left");
  assert.equal(seatsLabel(0, true, true), "0 seats left");
  // a course the Conflict Sheets list only as TBA is off too: the tooltip never says it is missing from them
  assert.equal(notOfferedTitle("90-713"), "No section of 90-713 with a meeting time this term");
  assert.doesNotMatch(notOfferedTitle("90-819"), /Conflict Sheets|courses tab/);
});

test("round 9, QA U12: decided choices that reach no student fold into one line", async () => {
  const { splitByStudents, noStudentsLine } = await import("./choices.ts");
  const ds = dataset();
  const da = item("MS-DA", ["90-819", "95-888"]); // zzstu001 only: 002 is exempt, 003 has a placement
  const bida = item("BIDA", ["90-819", "95-888"]); // zzstu004
  const none1 = item("MSPPM", ["90-819", "95-888"]); // no MSPPM student in the dataset
  const none2 = item("MISM", ["95-703", "95-888"]);
  const split = splitByStudents(ds, [da, none1, bida, none2]);
  assert.deepEqual(split.some.map((i) => i.program), ["MS-DA", "BIDA"], "order kept");
  assert.deepEqual(split.none.map((i) => i.program), ["MSPPM", "MISM"]);
  // before the checked dataset loads nothing is known: every row stays a row
  assert.deepEqual(splitByStudents(null, [da, none1]), { some: [da, none1], none: [] });
  // 2026-11-06 (the Builder's live QA): the folded line says why the picks reach nobody (a Master letter settles each)
  assert.equal(noStudentsLine(14), "14 choices reach no students today: every student of those programs already has a Master letter or an exemption for one option, which settles it; the pick stays on file for anyone who arrives without one");
  assert.equal(noStudentsLine(1), "1 choice reaches no students today: every student of that program already has a Master letter or an exemption for one option, which settles it; the pick stays on file for anyone who arrives without one");
  // the panel draws the folded ones under one summary, each still with its Undo
  const { readFileSync } = await import("node:fs");
  const panel = readFileSync(new URL("../components/ChoicesPanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /const decidedSplit = splitByStudents\(ds, decided\);/);
  assert.match(panel, /<ul className=\{s\.items\}>\{decidedSplit\.some\.map\(decidedRow\)\}<\/ul>/);
  assert.match(panel, /<summary className="small">\{noStudentsLine\(decidedSplit\.none\.length\)\}<\/summary>\s*<ul className=\{s\.items\}>\{decidedSplit\.none\.map\(decidedRow\)\}<\/ul>/);
});

test("2026-11-05 (Codex review of PR #131): the choices a Curriculum map gave go with a convert that has no map in the slot", async () => {
  // the cores on file hold both alternatives of every "A or B" cell, so the choices must travel with them or the
  // build would require both; a choice found on the Conflict Sheets alone is this term's sheets' business
  const map = item("MS-DA", ["90-710", "90-709"], { sources: [{ file: "Curriculum map", sheet: "Sheet1", rows: [8], label: "Economics (90-710; 90-709)" }] });
  const both = item("MS-DA", ["90-819", "95-888"], {
    sources: [
      { file: "Conflict Sheets", sheet: "DA", rows: [4, 5], label: "90819 OR / 95888 OR" },
      { file: "Curriculum map", sheet: "Sheet1", rows: [10], label: "Python 2 or DFP (90-819; 95-888)" },
    ],
  });
  const carried = item("HCA", ["90-819", "95-888"], { sources: [{ file: CURRICULUM_ON_FILE, sheet: "", rows: [], label: "Python 2 or DFP (90-819; 95-888)" }] });
  const orOnly = item("MSISPM", ["90-812", "95-888"], { sources: [{ file: "Conflict Sheets", sheet: "MSISPM", rows: [3, 4], label: "90812 OR / 95888 OR" }] });
  assert.deepEqual(curriculumChoicesOnFile([orOnly, both, carried, map]), [
    { program: "HCA", courses: ["90-819", "95-888"], label: "Python 2 or DFP (90-819; 95-888)" },
    { program: "MS-DA", courses: ["90-710", "90-709"], label: "Economics (90-710; 90-709)" },
    { program: "MS-DA", courses: ["90-819", "95-888"], label: "Python 2 or DFP (90-819; 95-888)" },
  ]);
  assert.deepEqual(curriculumChoicesOnFile([]), []);
  assert.deepEqual(curriculumChoicesOnFile([orOnly]), []);
  assert.equal(describeSource(carried.sources[0]), "Curriculum map on file", "the panel says where a carried choice came from");
  // Upload reads the saved list fresh and sends it only when the Curriculum map slot is empty (a map is the whole truth)
  const { readFileSync } = await import("node:fs");
  const page = readFileSync(new URL("../app/(app)/upload/page.tsx", import.meta.url), "utf8");
  assert.match(page, /if \(!staged\.curriculum_map\) \{\s*const saved = await api\.getChoices\(term\.id\)/);
  assert.match(page, /choicesOnFile = curriculumChoicesOnFile\(saved\.items\);/);
  assert.match(page, /\.\.\.\(choicesOnFile\.length \? \{ choicesOnFile \} : \{\}\),/);
});

test("review (2026-11-21): History says an undone pick is built as if nothing was picked, and so does the panel's sync line", async () => {
  const { readFileSync } = await import("node:fs");
  const history = readFileSync(new URL("../app/(app)/history/page.tsx", import.meta.url), "utf8");
  // 2026-11-21: an undone override; an old pick cleared says it never applied (the test of that change, below).
  // Round 4: History does not know whether the choice is a cell of the curriculum, so it promises no first course (a
  // choice found on the Conflict Sheets only may add none); it names the usual case
  assert.match(history, /const PICK_UNDONE_WORDS = "Pick undone; the choice is built as if nothing was picked \(for a cell of the Curriculum map, its first course\)";/);
  assert.match(history, /and no longer applied" : PICK_UNDONE_WORDS;/);
  assert.doesNotMatch(history, /the requirement takes its first course again/);
  assert.doesNotMatch(history, /needs a choice again/);
  const panel = readFileSync(new URL("../components/ChoicesPanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /no longer appl\$\{sync\.reopened === 1 \? "ies" : "y"\} \(\$\{sync\.reopened === 1 \? "it is" : "each is"\} built as if nothing was picked, unless you pick again\)/);
  assert.doesNotMatch(panel, /the first course is used unless you pick again/);
  assert.doesNotMatch(panel, /a new answer/);
});

// ---------- 2026-11-21 (the owner, "Stop applying them"): picks saved under the retired "which default" question ----------
test("2026-11-21: a pick saved under the old question (no override mark) never applies, whatever it picked; an override does", async () => {
  const { isOverride, retiredItems, splitDecisions } = await import("./choices.ts");
  const ds = dataset();
  const it = item("MS-DA", ["90-819", "95-888"]);
  const old = retiredDecision(it, "95-888");
  // the mark alone decides: `true` only. A missing, false or non-boolean value (no path writes one) is an old pick
  assert.equal(isOverride(decision(it, "95-888")), true);
  for (const d of [old, { ...old, override: false }, { ...old, override: "true" }, { ...old, override: 1 }, null, undefined]) {
    assert.equal(isOverride(d), false, JSON.stringify(d));
  }
  // a course, either and neither: none applies, so the cell takes its first course (pending), and it is not a
  // reopened override (that is an override whose option lost its sections)
  for (const pick of ["90-819", "95-888", FILL_BY_SEATS]) {
    const d = retiredDecision(it, pick);
    assert.equal(decisionApplies(it, d), false, pick);
    assert.deepEqual(pendingItems([it], [d]).map((i) => i.id), [it.id], pick);
    assert.deepEqual(reopenedItems([it], [d]), [], pick);
  }
  const noneOffered = item("MS-DA", ["90-819", "95-888"], {
    options: [{ course: "90-819", title: "", available: false }, { course: "95-888", title: "", available: false }],
  });
  assert.equal(decisionApplies(noneOffered, retiredDecision(noneOffered, NEITHER)), false);
  assert.equal(decisionApplies(noneOffered, decision(noneOffered, NEITHER)), true);
  // a build writes nothing for it (the SAME dataset), whether or not its choice is still listed
  assert.equal(applyChoices(ds, [it], [old]), ds);
  assert.equal(applyChoices(ds, [], [old]), ds, "a choice no longer listed: the pick's own courses are not used either");
  for (const pick of [FILL_BY_SEATS, "90-819"]) assert.equal(applyChoices(ds, [it], [retiredDecision(it, pick)]), ds, pick);
  // the same pick made again through the override applies
  assert.equal(applyChoices(ds, [it], [decision(it, "95-888")]).placements.zzstu001.da_hca_python, "95-888");
  // next to an override of another program, only the override is written
  const bida = item("BIDA", ["90-819", "95-888"]);
  const live = decision(bida, "90-819");
  const mixed = applyChoices(ds, [it, bida], [old, live]);
  assert.equal(mixed.placements.zzstu001?.da_hca_python, undefined, "MS-DA keeps its first course");
  assert.equal(mixed.placements.zzstu004.da_hca_python, "90-819");
  // the split the server answers with: overrides in `decisions`, the old picks in `retired`, order kept
  assert.deepEqual(splitDecisions([old, live]), { live: [live], retired: [old] });
  assert.deepEqual(splitDecisions([]), { live: [], retired: [] });
  // the choices Upload marks: an old pick on a listed choice with no override since
  assert.deepEqual(retiredItems([it, bida], [old]).map((i) => i.id), [it.id]);
  assert.deepEqual(retiredItems([it], [old], [decision(it, "90-819")]), [], "an override saving for it replaces the old pick");
  assert.deepEqual(retiredItems([bida], [old]), [], "an old pick whose choice is gone is not listed");
  assert.deepEqual(retiredItems([it], undefined), [], "an older server sends no list");
  assert.deepEqual(retiredItems([it], [decision(it, "90-819")]), [], "a marked pick is never an old one");
});

test("2026-11-21: the override still never touches an exempt or placed student (the optional override is unchanged)", () => {
  const ds = dataset();
  ds.placements.zzstu005 = { "course_95-888": "EXEMPT" };
  ds.students.push({ andrewId: "zzstu005", program: "MS-DA" });
  const it = item("MS-DA", ["90-819", "95-888"]);
  for (const pick of ["90-819", FILL_BY_SEATS]) {
    const out = applyChoices(ds, [it], [decision(it, pick)]);
    assert.equal(out.placements.zzstu001.da_hca_python, pick);
    assert.equal(out.placements.zzstu002, undefined, "an exemption for the choice: nothing written");
    assert.equal(out.placements.zzstu003.da_hca_python, "95-888", "an exam placement on file is kept");
    assert.deepEqual(out.placements.zzstu005, { "course_95-888": "EXEMPT" }, "an EXEMPT mark on a course of the choice: nothing written");
  }
});

test("review (2026-11-21, rule 8): a course override on a choice found on the Conflict Sheets only never reaches exempt or placed students", async () => {
  await import("./ts-resolve.mjs"); // final-check.ts imports ./choices without an extension
  const { requirementsOf } = await import("./final-check.ts");
  const { cellsNeedingExemptRule } = await import("./exempt-rule.ts");
  const prog = (name, coreCourses) => ({ name, coreCourses, coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" });
  // MSISPM's Curriculum map lists neither course; a "90819 OR / 95888 OR" block on its Conflict Sheets tab made the group.
  // zzcs001 holds an exam placement in 90-819, zzcs002 nothing, zzcs003 is exempt from 90-819
  const ds = {
    v: 1,
    sections: [],
    students: ["zzcs001", "zzcs002", "zzcs003"].map((andrewId) => ({ andrewId, program: "MSISPM" })),
    programs: [prog("MSISPM", ["94-700"])],
    exemptions: { zzcs003: ["90-819"] },
    placements: { zzcs001: { "course_90-819": "90-819" }, zzcs003: { "course_90-819": "EXEMPT" } },
    placementGroups: [{ id: "or_msispm_90819", courses: ["90-819", "95-888"], programs: ["MSISPM"] }],
  };
  const it = item("MSISPM", ["90-819", "95-888"], { sources: [{ file: "Conflict Sheets", sheet: "MSISPM", rows: [7, 8], label: "90819 OR / 95888 OR" }] });
  const req = (d, aid) => requirementsOf(d, aid, "MSISPM");
  for (const pick of ["95-888", "90-819", FILL_BY_SEATS]) {
    const out = applyChoices(ds, [it], [decision(it, pick)]);
    // every course of the choice is listed, as Either and Neither always did, so the group applies (two listed)
    assert.deepEqual(out.programs[0].coreCourses, ["94-700", "90-819", "95-888"], pick);
    // the student with no placement or exemption takes the pick
    assert.deepEqual(req(out, "zzcs002"), { definite: ["94-700"], groups: [{ courses: ["90-819", "95-888"], pick }] }, pick);
    // the exam placement stands: its own course, never the pick on top (one course of the cell)
    assert.deepEqual(req(out, "zzcs001"), { definite: ["94-700"], groups: [{ courses: ["90-819", "95-888"], pick: "90-819" }] }, pick);
    // the exempt student is never given the pick: the cell's exempt answer decides ("All of them" until Erin answers,
    // and the build asks her, since the cell now applies)
    assert.equal(out.placements.zzcs003.or_msispm_90819, undefined, pick);
    assert.deepEqual(req(out, "zzcs003"), { definite: ["94-700"], groups: [] }, pick);
    assert.deepEqual(cellsNeedingExemptRule(out, []).map((c) => c.key), ["MSISPM|90-819;95-888"], pick);
    assert.deepEqual(req({ ...out, exemptRules: { "MSISPM|90-819;95-888": "first_only" } }, "zzcs003").groups, [{ courses: ["90-819", "95-888"], pick: "" }], pick);
  }
  // a program that lists one course of the choice keeps today's rule: a pick of another course is added (two listed,
  // the group applies); a pick of the listed one adds nothing, and that course stays the program's own core
  const one = { ...ds, programs: [prog("MSISPM", ["94-700", "95-888"])] };
  assert.deepEqual(applyChoices(one, [it], [decision(it, "90-819")]).programs[0].coreCourses, ["94-700", "95-888", "90-819"]);
  assert.deepEqual(applyChoices(one, [it], [decision(it, "95-888")]).programs[0].coreCourses, ["94-700", "95-888"]);
});

test("2026-11-21: the words for an old pick name it and say the first course is used until Erin picks again", async () => {
  const { retiredLine, retiredReason } = await import("./choices.ts");
  const it = item("MS-DA", ["90-819", "95-888"]);
  assert.equal(
    retiredReason(retiredDecision(it, "95-888")),
    'Your earlier pick (95-888) was saved under the old "which default" question and is no longer applied: students take the first course unless you pick again.',
  );
  assert.match(retiredReason(retiredDecision(it, FILL_BY_SEATS)), /^Your earlier pick \(Either: fill by seats\) was saved/);
  assert.equal(retiredLine(0), "");
  assert.equal(
    retiredLine(1),
    '1 pick was saved under the old "which default" question, before the first course became the default. It is no longer applied: students take the first course unless you pick again below.',
  );
  assert.match(retiredLine(14), /^14 picks were saved under the old "which default" question, .* They are no longer applied: /);
  for (const words of [retiredReason(retiredDecision(it, "95-888")), retiredLine(1), retiredLine(14)]) assert.doesNotMatch(words, /\u2014/, "no em dash");
});

test("review (2026-11-21): an old pick on a choice found on the Conflict Sheets only says what its students take now, never the first course", async () => {
  const { choiceDefault, listedCourses, retiredLine, retiredReason } = await import("./choices.ts");
  const prog = (name, coreCourses) => ({ name, coreCourses });
  const it = item("MISM", ["90-819", "95-888"], { sources: [{ file: "Conflict Sheets", sheet: "MISM", rows: [7, 8], label: "90819 OR / 95888 OR" }] });
  const old = retiredDecision(it, "95-888");
  // what the program's curriculum lists decides: none, one, both; unknown before the checked dataset is loaded
  assert.deepEqual(listedCourses({ programs: [prog("MISM", ["95-703", "95-710"])] }, it), []);
  assert.deepEqual(listedCourses({ programs: [prog("MISM", ["95-888", "95-703"])] }, it), ["95-888"]);
  assert.deepEqual(listedCourses({ programs: [prog("MISM", ["95-888", "90-819"])] }, it), ["90-819", "95-888"]);
  assert.equal(listedCourses(null, it), null);
  assert.equal(listedCourses({ students: [] }, it), null);
  // lists none: the requirement is not the program's (models.groups_for), so the choice adds no course; the chip says so
  assert.equal(
    retiredReason(old, it, { kind: "none" }),
    'Your earlier pick (95-888) was saved under the old "which default" question and is no longer applied. MISM\'s curriculum lists none of these courses, so this choice adds no course for MISM unless you pick again.',
  );
  // lists one: that course stays the program's own core
  assert.equal(
    retiredReason(old, it, { kind: "one", course: "95-888" }),
    'Your earlier pick (95-888) was saved under the old "which default" question and is no longer applied: students take 95-888, the course MISM\'s curriculum lists, unless you pick again.',
  );
  // lists two or more (a cell of the curriculum), or no kind given: the first course, as before
  for (const now of [{ kind: "first" }, undefined]) assert.match(retiredReason(old, it, now), /: students take the first course unless you pick again\.$/);
  // round 4: not known yet (a choice found on the Conflict Sheets only, before the checked data is loaded): nothing is
  // promised. It said "students take the first course" until the data loaded
  assert.equal(
    retiredReason(old, it, { kind: "unknown" }),
    'Your earlier pick (95-888) was saved under the old "which default" question and is no longer applied. This choice was found on the Conflict Sheets only, and what its students take now shows once the term\'s checked data is loaded.',
  );
  assert.deepEqual(choiceDefault(null, it), { kind: "unknown" });
  // the line over the list stops promising the first course once one of them does not take one
  assert.equal(
    retiredLine(2, false),
    '2 picks were saved under the old "which default" question, before the first course became the default. They are no longer applied: each choice below says what its students take now, unless you pick again.',
  );
  for (const words of [retiredReason(old, it, { kind: "none" }), retiredReason(old, it, { kind: "one", course: "95-888" }), retiredReason(old, it, { kind: "unknown" }), retiredLine(2, false)]) {
    assert.doesNotMatch(words, /\u2014/, "no em dash");
  }
  // the panel passes what each choice gives with no pick, and the line knows whether every old pick's choice takes its first
  const { readFileSync } = await import("node:fs");
  const panel = readFileSync(new URL("../components/ChoicesPanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /const now = choiceDefault\(ds, item\);/);
  assert.match(panel, /\{before && <Chip tone="warn">\{retiredReason\(before, item, now\)\}<\/Chip>\}/);
  assert.match(panel, /const oldFirst = old\.every\(\(i\) => choiceDefault\(ds, i\)\.kind === "first"\);/);
  assert.match(panel, /\{retiredLine\(old\.length, oldFirst\)\}/);
});

// ---------- review (2026-11-21, round 4): a choice with no pick is worded by what a build gives it ----------
/** A choice the Conflict Sheets alone list for MISM ("90819 OR" / "95888 OR"), and the checked dataset of each shape:
 *  the program's curriculum lists none of its courses, one of them, or both (as separate rows, so the OR is what makes
 *  them a requirement). The group is the one the convert makes for the block (school_bundle._groups_from_choices). */
const OR_ONLY = () => item("MISM", ["90-819", "95-888"], { sources: [{ file: "Conflict Sheets", sheet: "MISM", rows: [7, 8], label: "90819 OR / 95888 OR" }] });
const orOnlyDataset = (cores, groupCourses = ["90-819", "95-888"]) => ({
  v: 1,
  sections: [],
  students: [{ andrewId: "zzcs001", program: "MISM" }],
  programs: [{ name: "MISM", coreCourses: cores, coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
  exemptions: {},
  placements: {},
  placementGroups: [{ id: "or_mism_90819_or_95888_or", courses: groupCourses, programs: ["MISM"] }],
});
const SHAPES = { none: ["95-703"], one: ["95-703", "95-888"], two: ["95-703", "90-819", "95-888"] };

test("round 4: a choice found on the Conflict Sheets only is never worded as taking its first course unless the build gives it", async () => {
  const { choiceDefault, noDefaultWords, pendingCounts } = await import("./choices.ts");
  await import("./ts-resolve.mjs"); // final-check.ts imports ./choices without an extension
  const { requirementsOf } = await import("./final-check.ts");
  const { snakeKeys } = await import("./wire-keys.ts");
  const { spawnSync } = await import("node:child_process");
  const { existsSync } = await import("node:fs");
  const it = OR_ONLY();
  // what the ENGINE asks for, for the one student with no placement and no exemption (models.Dataset.required_courses)
  const python = existsSync(".venv/bin/python") ? ".venv/bin/python" : existsSync(".venv/Scripts/python.exe") ? ".venv/Scripts/python.exe" : "python";
  const code = `
import json, sys
from scheduler.webapi import dataset_from_json
print(json.dumps({k: dataset_from_json(d).required_courses("zzcs001") for k, d in json.load(sys.stdin).items()}))
`;
  const out = spawnSync(python, ["-c", code], {
    input: JSON.stringify(Object.fromEntries(Object.entries(SHAPES).map(([k, cores]) => [k, snakeKeys(orOnlyDataset(cores))]))),
    encoding: "utf8",
    env: { ...process.env, PYTHONUTF8: "1" },
  });
  assert.equal(out.status, 0, out.stderr);
  const built = JSON.parse(out.stdout);
  assert.deepEqual(built, { none: ["95-703"], one: ["95-703", "95-888"], two: ["95-703", "90-819"] }, "the build: no course, the listed course, the first course");
  const expected = {
    none: [{ kind: "none" }, "MISM's curriculum lists none of these courses, so this choice adds no course for MISM unless you pick.", { first: 0, noDefault: 1, unknown: 0 }],
    one: [{ kind: "one", course: "95-888" }, "Students take 95-888, the course MISM's curriculum lists, unless you pick.", { first: 0, noDefault: 1, unknown: 0 }],
    two: [{ kind: "first" }, "", { first: 1, noDefault: 0, unknown: 0 }],
  };
  for (const [shape, cores] of Object.entries(SHAPES)) {
    const ds = orOnlyDataset(cores);
    const now = choiceDefault(ds, it);
    const [kind, words, counts] = expected[shape];
    assert.deepEqual(now, kind, shape);
    assert.equal(noDefaultWords(it, now), words, shape);
    assert.deepEqual(pendingCounts(ds, [it]), counts, shape);
    // the words against the build: "first course" is said only where the engine asks for the choice's first course
    const first = built[shape].includes(it.courses[0]);
    assert.equal(now.kind === "first", first, `${shape}: said to take its first course only if the build gives it`);
    if (now.kind === "one") assert.ok(built[shape].includes(now.course) && !first, shape);
    if (now.kind === "none") assert.ok(!it.courses.some((c) => built[shape].includes(c)), shape);
    // and the gate's twin of the engine reads the same requirement
    const req = requirementsOf(ds, "zzcs001", "MISM");
    assert.deepEqual(req.groups.map((g) => g.courses), now.kind === "first" ? [it.courses] : [], shape);
    for (const sentence of [noDefaultWords(it, now)]) assert.doesNotMatch(sentence, /\u2014/, "no em dash");
  }
  // before the checked dataset is loaded nothing is known about such a choice, so nothing is promised; a choice the
  // Curriculum map lists (this term's, or one kept on file) is a cell of the program: its first course
  assert.deepEqual(choiceDefault(null, it), { kind: "unknown" });
  assert.equal(noDefaultWords(it, { kind: "unknown" }), "This choice was found on the Conflict Sheets only, and what its students take without a pick shows once the term's checked data is loaded.");
  const cell = item("MISM", ["90-819", "95-888"]);
  const carried = item("MISM", ["90-819", "95-888"], { sources: [{ file: CURRICULUM_ON_FILE, sheet: "", rows: [], label: "Python 2 or DFP (90-819; 95-888)" }] });
  for (const mapped of [cell, carried]) assert.deepEqual(choiceDefault(null, mapped), { kind: "first" });
  assert.deepEqual(choiceDefault({ students: [] }, it), { kind: "unknown" }, "a dataset view with no programs is not loaded");
  assert.deepEqual(pendingCounts(null, [it, cell, carried]), { first: 2, noDefault: 0, unknown: 1 });
  // once loaded, the checked dataset decides for every choice, a map's too
  assert.deepEqual(choiceDefault(orOnlyDataset(SHAPES.none), cell), { kind: "none" });
  // mixed: the title counts each kind apart
  const stats = item("MSPPM", ["90-707", "90-711"]);
  const mixed = { ...orOnlyDataset(SHAPES.none) };
  mixed.programs = [...mixed.programs, { name: "MSPPM", coreCourses: ["90-707", "90-711"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" }];
  mixed.placementGroups = [...mixed.placementGroups, { id: "choice_MSPPM_0", courses: ["90-707", "90-711"], programs: ["MSPPM"] }];
  assert.deepEqual(pendingCounts(mixed, [stats, it]), { first: 1, noDefault: 1, unknown: 0 });
  assert.equal(pendingHeadline(...Object.values(pendingCounts(mixed, [stats, it]))), "1 either-or course takes the first course by default; 1 more has no default");
});

test("round 4: an OR block that joined a cell listing the same courses in another order names the course its students take", async () => {
  const { choiceDefault, noDefaultWords, retiredReason, reopenReason } = await import("./choices.ts");
  await import("./ts-resolve.mjs");
  const { requirementsOf } = await import("./final-check.ts");
  // the block reads "95888 OR" then "90819 OR" on the MISM tab; another program's map cell is (90-819; 95-888), and the
  // block joined that group (school_bundle._groups_from_choices: by the same courses, the cell's order kept). MISM's
  // curriculum lists both courses, so the requirement applies and its first course is the CELL's, 90-819, not the first
  // course the choice lists on Upload
  const it = item("MISM", ["95-888", "90-819"], { sources: [{ file: "Conflict Sheets", sheet: "MISM", rows: [7, 8], label: "95888 OR / 90819 OR" }] });
  const ds = orOnlyDataset(SHAPES.two);
  ds.placementGroups = [{ id: "choice_MS-DA_5", courses: ["90-819", "95-888"], programs: ["MS-DA", "MISM"] }];
  assert.deepEqual(requirementsOf(ds, "zzcs001", "MISM").groups, [{ courses: ["90-819", "95-888"], pick: "" }]);
  const now = choiceDefault(ds, it);
  assert.deepEqual(now, { kind: "first", course: "90-819" });
  assert.equal(noDefaultWords(it, now), "Students take 90-819, which the files list first for this requirement, unless you pick.");
  assert.match(retiredReason(retiredDecision(it, "95-888"), it, now), /is no longer applied: students take 90-819, which the files list first for this requirement, unless you pick again\.$/);
  // the same order as the group: the plain first course, nothing to add
  const same = item("MISM", ["90-819", "95-888"], { sources: it.sources });
  assert.deepEqual(choiceDefault(ds, same), { kind: "first" });
  assert.equal(noDefaultWords(same, choiceDefault(ds, same)), "");
  // a reopened override says what the choice gives now, by the same kinds
  const lost = { ...OR_ONLY(), options: [{ course: "90-819", title: "", available: true }, { course: "95-888", title: "", available: false }] };
  const picked = decision(lost, "95-888");
  assert.equal(reopenReason(lost, picked), "Your earlier pick (95-888) has no sections this term since the last upload; the first course is used unless you pick again.");
  assert.equal(reopenReason(lost, picked, { kind: "first" }), reopenReason(lost, picked));
  assert.equal(
    reopenReason(lost, picked, { kind: "none" }),
    "Your earlier pick (95-888) has no sections this term since the last upload; MISM's curriculum lists none of these courses, so this choice adds no course for MISM unless you pick again.",
  );
  assert.equal(
    reopenReason(lost, picked, { kind: "one", course: "90-819" }),
    "Your earlier pick (95-888) has no sections this term since the last upload; students take 90-819, the course MISM's curriculum lists, unless you pick again.",
  );
  assert.match(reopenReason(lost, decision(lost, NEITHER), { kind: "none" }), /^90-819 now has sections this term; MISM's curriculum lists none of these courses, /);
});

test("round 4: the Upload panel, the convert banner, History and the Dashboard promise a first course only where a build gives one", async () => {
  const { readFileSync } = await import("node:fs");
  const panel = readFileSync(new URL("../components/ChoicesPanel.tsx", import.meta.url), "utf8");
  // the title counts the choices by what a build gives them, and a choice with no first course says so on its own line
  assert.match(panel, /const counts = pendingCounts\(ds, pending\);/);
  assert.match(panel, /title=\{pending\.length \? pendingHeadline\(counts\.first, counts\.noDefault, counts\.unknown\) : "Every course choice is made"\}/);
  assert.match(panel, /const plain = !reopen && !before \? noDefaultWords\(item, now\) : "";/);
  assert.match(panel, /\{plain && <Chip tone="warn">\{plain\}<\/Chip>\}/);
  assert.match(panel, /\{reopen && <Chip tone="warn">\{reopenReason\(item, reopen, now\)\}<\/Chip>\}/);
  // the first paragraph says "each takes the first course" only while every choice with no pick does
  const flat = panel.replace(/\s+/g, " ");
  assert.match(flat, /\{counts\.noDefault \+ counts\.unknown === 0 \? \( <> Each takes the <strong>first course<\/strong> by default, so Build schedule runs without a pick\. <\/> \) : \(/);
  assert.match(flat, /A choice the program&apos;s curriculum lists takes the <strong>first course<\/strong> by default\. Each of the others says below what its students take\. Build schedule runs without a pick\./);
  // the convert banner is written before the check, so it promises nothing per choice
  const workbooks = readFileSync(new URL("../app/(app)/upload/school-workbooks.ts", import.meta.url), "utf8");
  assert.match(workbooks, /either-or choice\(s\), listed below with what each takes if you pick nothing \(from /);
  assert.doesNotMatch(workbooks, /each taking its first course/);
  // the Dashboard's feed counts every choice the convert found, so it says only that a pick is optional
  const dashboard = readFileSync(new URL("../app/(app)/page.tsx", import.meta.url), "utf8");
  assert.match(dashboard, /found \{String\(m\.count \?\? 0\)\} either-or courses \(a pick is optional\)/);
  assert.doesNotMatch(dashboard, /first course by default\)</);
});

test("review (2026-11-21): the docs say a convert without a Curriculum map keeps the overrides on file, never the old picks", async () => {
  const { readFileSync } = await import("node:fs");
  const doc = (name) => readFileSync(new URL(`../../docs/${name}`, import.meta.url), "utf8").replace(/\s+/g, " ");
  for (const name of ["HANDOFF.md", "API_CONTRACT.md", "CLIENT_GUIDE.md"]) {
    assert.doesNotMatch(doc(name), /the picks on file still apply|your earlier picks still apply/, name);
  }
  for (const name of ["HANDOFF.md", "API_CONTRACT.md"]) {
    assert.match(doc(name), /the same item ids, so the overrides on file still apply, while a pick saved under the old "which default" question still does not/, name);
  }
  assert.match(doc("CLIENT_GUIDE.md"), /your earlier overrides still apply/);
});

test("review (2026-11-21): the Dashboard and History name a pick in Upload's words, never the stored code (ANY, NONE)", async () => {
  const { pickLabel } = await import("./choices.ts");
  assert.equal(pickLabel(FILL_BY_SEATS), "Either: fill by seats");
  assert.equal(pickLabel(NEITHER), "Neither: no sections this term");
  assert.equal(pickLabel("90-711"), "90-711", "a course number reads as it is");
  const { readFileSync } = await import("node:fs");
  const dashboard = readFileSync(new URL("../app/(app)/page.tsx", import.meta.url), "utf8");
  const history = readFileSync(new URL("../app/(app)/history/page.tsx", import.meta.url), "utf8");
  for (const [page, src] of [["Dashboard", dashboard], ["History", history]]) {
    assert.match(src, /import \{ pickLabel \} from "@\/lib\/choices";/, page);
  }
  // every pick the Dashboard's feed names (picked, cleared, undone) goes through pickLabel
  assert.equal((dashboard.match(/mono\(pickLabel\(str\(m\.pick\)\)\)/g) ?? []).length, 4);
  assert.doesNotMatch(dashboard, /mono\(str\(m\.pick\)\)/);
  // History's Change column for a pick and an undone pick
  assert.match(history, /\?\? ""\} \u2192 \$\{pickLabel\(t\("pick"\)\)\}`;/);
  assert.match(history, /\?\? ""\} \(was \$\{pickLabel\(t\("pick"\)\)\}\)`;/);
  assert.doesNotMatch(history, /\$\{t\("pick"\)\}/);
});

test("2026-11-21: Upload marks each old pick on its choice with the pick buttons, a pick saved there is an override, and History says which rows no longer apply", async () => {
  const { readFileSync } = await import("node:fs");
  const panel = readFileSync(new URL("../components/ChoicesPanel.tsx", import.meta.url), "utf8");
  // each choice with an old pick is listed with the others (pending: built as if nothing was picked) and says so
  assert.match(panel, /const old = retiredItems\(items, state\.retired, decisions\);/);
  assert.match(panel, /\{before && <Chip tone="warn">\{retiredReason\(before, item, now\)\}<\/Chip>\}/);
  assert.match(panel, /\{retiredLine\(old\.length, oldFirst\)\}/);
  // the pick shown while it saves is an override and replaces the old pick at once
  assert.match(panel, /decidedAt: now, scope, override: true as const \}\)\),/);
  assert.match(panel, /\.\.\.\(prev\.retired \? \{ retired: prev\.retired\.filter\(\(d\) => !ids\.has\(d\.itemId\)\) \} : \{\}\),/);
  // "Clear the old picks" is the undo route on the old picks only, and the server leaves an override alone
  assert.match(panel, /\(\) => api\.undoChoices\(termId, old\.map\(\(i\) => i\.id\), \{ retiredOnly: true \}\),/);
  const client = readFileSync(new URL("./api.ts", import.meta.url), "utf8");
  assert.match(client, /\{ action: "undo", itemIds, \.\.\.\(opts\.retiredOnly \? \{ retiredOnly: true \} : \{\}\) \}/);
  // a sync from before the change (it counted the old picks as kept) shows no counts
  assert.match(panel, /const sync = typeof state\.lastSync\?\.retired === "number" \? state\.lastSync : null;/);
  const history = readFileSync(new URL("../app/(app)/history/page.tsx", import.meta.url), "utf8");
  assert.match(history, /m\.override === true\s*\? m\.scope === "same"\s*\? "One override applied to every program with this choice"\s*: "Override for this program"\s*: RETIRED_PICK_WORDS;/);
  // review (2026-11-21): the choice is built as if nothing was picked; that is no first course for a choice found on
  // the Conflict Sheets only that the program's curriculum does not list, so History promises none
  assert.match(history, /const RETIRED_PICK_WORDS = "Picked under the old \\"which default\\" question; no longer applied \(the choice is built as if nothing was picked, unless an override is picked\)";/);
  assert.match(history, /m\.retired === true \? "Old pick cleared; it was saved under the old \\"which default\\" question and no longer applied"/);
  const dashboard = readFileSync(new URL("../app/(app)/page.tsx", import.meta.url), "utf8");
  assert.match(dashboard, /old "which default" question, no longer applied/);
  assert.match(dashboard, /cleared the old \{mono\(pickLabel\(str\(m\.pick\)\)\)\} pick for \{str\(m\.program\)\}/);
});
