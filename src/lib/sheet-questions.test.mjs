// node --test src/lib/sheet-questions.test.mjs: the questions about the exemptions sheet (2026-11-20, the build plan
// 3.1, 3.5 and 5.1): what the server stores, when an answer still applies, what an answer writes into the dataset a
// build uses, and that scripts/live_setb.py (the Python mirror the Set B figures are built with) writes the same.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const Q = await import("./sheet-questions.ts");
const { SheetQuestionsPendingError, datasetForBuild } = await import("./build-choices.ts");

const python = existsSync(".venv/bin/python") ? ".venv/bin/python" : existsSync(".venv/Scripts/python.exe") ? ".venv/Scripts/python.exe" : "python";
const STATS = ["90-707", "90-711", "90-777"];

const unreadable = (over = {}) => ({
  id: "test006|90-707+90-711+90-777",
  kind: "unreadable",
  andrewId: "test006",
  courses: STATS,
  label: "Statistics",
  cells: [{ sheet: "Students", row: 7, course: "90-711", read: "unreadable", value: "", section: "", why: "two_courses", named: "90-707, 90-777" }],
  options: [
    { id: "exempt", label: "Exempt from Statistics" },
    { id: "takes:90-707", label: "Takes 90-707" },
    { id: "takes:90-711", label: "Takes 90-711" },
    { id: "takes:90-777", label: "Takes 90-777" },
    { id: "not_listed", label: "Not on the sheet (the build treats the student as not listed)" },
  ],
  fingerprint: "0123456789abcdef",
  ...over,
});
const disagree = () => ({
  id: "test001|90-707+90-711+90-777",
  kind: "disagree",
  andrewId: "test001",
  courses: STATS,
  label: "Statistics",
  cells: [
    { sheet: "Students", row: 2, course: "90-711", read: "placement", value: "90-711", section: "A", why: "", named: "" },
    { sheet: "90711 exemptions", row: 2, course: "90-711", read: "exempt", value: "EXEMPT", section: "", why: "", named: "" },
  ],
  options: [{ id: "takes:90-711", label: "Takes 90-711" }, { id: "exempt", label: "Exempt from Statistics" }],
  fingerprint: "fedcba9876543210",
});
const other = () => ({
  ...unreadable(),
  id: "test009|90-707+90-711+90-777",
  andrewId: "test009",
  cells: [{ sheet: "90711 exemptions", row: 3, course: "90-711", read: "unreadable", value: "", section: "", why: "other_course", named: "95-703" }],
  options: [{ id: "exempt", label: "Exempt from Statistics" }, { id: "instead:90-711:95-703", label: "Takes 95-703 instead of 90-711" }, { id: "not_listed", label: "Not on the sheet" }],
});
// validate's placement_impact rows on Set B's shape: MS-DA lists 90-777 only and the Master gives a 90-711 letter
const impact = [
  { andrewId: "test0302", program: "MS-DA", group: "g", options: STATS, placed: "90-711", listed: ["90-777"], curriculumWins: ["90-777"], masterWins: ["90-711"], differs: true },
  { andrewId: "test0301", program: "MS-DA", group: "g", options: STATS, placed: "90-711", listed: ["90-777"], curriculumWins: ["90-777"], masterWins: ["90-711"], differs: true },
  { andrewId: "test0303", program: "MS-DA", group: "g", options: STATS, placed: "EXEMPT", listed: ["90-777"], curriculumWins: ["90-777"], masterWins: [], differs: true, column: "90-711" },
  { andrewId: "test0304", program: "MS-DA", group: "g", options: STATS, placed: "90-777", listed: ["90-777"], curriculumWins: ["90-777"], masterWins: ["90-777"], differs: false },
  { andrewId: "test0401", program: "MISM", group: "g", options: STATS, placed: "90-711", listed: [], curriculumWins: [], masterWins: ["90-711"], differs: true },
];
const answer = (q, a) => ({ questionId: q.id, kind: q.kind, fingerprint: q.fingerprint, answer: a, decidedBy: "erin@school.edu", decidedAt: "2026-11-20T10:00:00Z" });
const dataset = () => ({
  v: 1,
  sections: [],
  students: ["test001", "test006", "test009", "test0301", "test0302", "test0303"].map((a) => ({ andrewId: a, program: a.startsWith("test03") ? "MS-DA" : "MSPPM" })),
  programs: [{ name: "MSPPM", coreCourses: STATS, coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
  exemptions: {},
  placements: {},
  placementGroups: [{ id: "stats", courses: STATS, programs: [] }],
});

test("cleanSheetQuestions keeps what Convert sent, never a cell's text, and refuses anything off", () => {
  const map = Q.mapQuestions(impact);
  const clean = Q.cleanSheetQuestions([unreadable(), disagree(), other(), ...map]);
  assert.equal(clean.length, 3 + map.length);
  assert.deepEqual(clean[0].cells[0], unreadable().cells[0]);
  // the text of a cell is never stored
  assert.equal(Q.cleanSheetQuestions([unreadable({ cells: [{ ...unreadable().cells[0], text: "90707 or 90777" }] })]), null);
  // bad course numbers, bad option ids, too many options, a repeated id, too many questions
  assert.equal(Q.cleanSheetQuestions([unreadable({ courses: ["9-0707"] })]), null);
  assert.equal(Q.cleanSheetQuestions([unreadable({ options: [{ id: "takes:907-07", label: "x" }] })]), null);
  assert.equal(Q.cleanSheetQuestions([unreadable({ options: [{ id: "drop everything", label: "x" }] })]), null);
  assert.equal(Q.cleanSheetQuestions([unreadable({ options: Array.from({ length: 9 }, (_, i) => ({ id: `takes:90-70${i}`, label: "x" })) })]), null);
  assert.equal(Q.cleanSheetQuestions([unreadable(), unreadable()]), null);
  assert.equal(Q.cleanSheetQuestions([unreadable({ id: "x".repeat(161) })]), null);
  assert.equal(Q.cleanSheetQuestions(Array.from({ length: Q.MAX_SHEET_QUESTIONS + 1 }, (_, i) => unreadable({ id: `q${i}` }))), null);
  assert.equal(Q.cleanSheetQuestions([{ ...map[0], students: Array.from({ length: Q.MAX_STUDENTS_PER_QUESTION + 1 }, (_, i) => `s${i}`) }]), null);
  assert.equal(Q.TOO_MANY_SHEET_QUESTIONS, "More than 1,000 cells need an answer. Fix the Master sheet first, then convert again.");
});

test("review of PR 170: a short text is cut before an emoji, never inside it, and a lone half of one is dropped from a text and refuses a name", () => {
  // cutText keeps at most `max` UTF-16 units and never half of a pair: Firestore refuses a lone half (a raw 500)
  assert.equal(Q.cutText("ABCDEFG😀", 8), "ABCDEFG");
  assert.equal(Q.cutText("ABCDEF😀", 8), "ABCDEF😀");
  assert.equal(Q.cutText("😀😀", 3), "😀");
  assert.equal(Q.cutText("😀", 1), "");
  assert.equal(Q.cutText("Stat\ud83distics", 120), "Statistics", "a lone half it came with is dropped");
  assert.equal(Q.cutText("x\udc00😀", 3), "x😀");
  assert.deepEqual([Q.hasLoneHalf("a😀b"), Q.hasLoneHalf("a\ud83d"), Q.hasLoneHalf("\ude00b"), Q.hasLoneHalf("")], [false, true, true, false]);
  // every short text the server keeps: one character past its most, the last character an emoji
  const q = unreadable({
    label: `${"a".repeat(119)}😀`,
    cells: [{ ...unreadable().cells[0], sheet: `${"s".repeat(59)}📘`, section: "ABCDEFG😀", why: `${"w".repeat(19)}😀`, named: `${"n".repeat(39)}😀` }],
    options: [{ id: "exempt", label: `${"o".repeat(119)}😀` }, ...unreadable().options.slice(1)],
  });
  const [kept] = Q.cleanSheetQuestions([q]);
  assert.deepEqual(
    [kept.label, kept.options[0].label, kept.cells[0].sheet, kept.cells[0].section, kept.cells[0].why, kept.cells[0].named],
    ["a".repeat(119), "o".repeat(119), "s".repeat(59), "ABCDEFG", "w".repeat(19), "n".repeat(39)],
  );
  const all = JSON.stringify(kept);
  assert.ok(!Q.hasLoneHalf(all), "no lone half anywhere in what is stored");
  // the page's own reading of a Convert answer cuts the same way
  const [read] = Q.fromConvert([{ ...q, cells: [{ ...q.cells[0], text: `${"t".repeat(59)}😀` }] }], true);
  assert.deepEqual([read.label, read.cells[0].section, read.cells[0].text], ["a".repeat(119), "ABCDEFG", "t".repeat(59)]);
  // a lone half in a name (a question's id, an Andrew ID, a program, a student) refuses the list: dropping it would
  // make another name
  const map = Q.mapQuestions(impact)[0];
  assert.equal(Q.cleanSheetQuestions([unreadable({ id: "test006\ud800|90-707+90-711+90-777" })]), null);
  assert.equal(Q.cleanSheetQuestions([unreadable({ andrewId: "test00\udc06" })]), null);
  assert.equal(Q.cleanSheetQuestions([{ ...map, program: "MS-DA\ud800" }]), null);
  assert.equal(Q.cleanSheetQuestions([{ ...map, students: [...map.students, "x\ud800"] }]), null);
  assert.ok(Q.cleanSheetQuestions([{ ...map, students: [...map.students, "x😀"] }]), "a whole emoji in a name is a name");
});

test("fromConvert reads the engine's answer and drops the text unless the page asks to keep it", () => {
  const raw = [{ ...unreadable(), andrewId: undefined, andrew_id: "test006", cells: [{ ...unreadable().cells[0], text: "90707 or 90777" }] }];
  const [q] = Q.fromConvert(raw);
  assert.equal(q.andrewId, "test006");
  assert.equal(q.cells[0].text, undefined);
  assert.equal(Q.fromConvert(raw, true)[0].cells[0].text, "90707 or 90777");
  assert.ok(Q.cleanSheetQuestions(Q.fromConvert(raw)), "what fromConvert gives passes the server's check");
});

test("an answer applies while the cells are the same and the answer is an option; a changed cell reopens it", () => {
  const q = unreadable();
  assert.ok(Q.answerApplies(q, answer(q, "takes:90-711")));
  assert.ok(!Q.answerApplies(q, answer(q, "takes:95-703")));
  assert.ok(!Q.answerApplies({ ...q, fingerprint: "1111111111111111" }, answer(q, "takes:90-711")));
  assert.deepEqual(Q.pendingSheet([q, disagree()], [answer(q, "exempt")]).map((x) => x.id), [disagree().id]);
  const changed = { ...q, fingerprint: "1111111111111111" };
  assert.deepEqual(Q.reopenedSheet([changed], [answer(q, "exempt")]).map((x) => x.id), [q.id]);
  assert.deepEqual(Q.pendingSheet([changed], [answer(q, "exempt")]).map((x) => x.id), [q.id]);
  assert.equal(Q.sheetPendingHeadline(1), "1 question about the exemptions sheet needs you before building");
  assert.equal(Q.sheetPendingHeadline(3), "3 questions about the exemptions sheet need you before building");
});

test("mapQuestions: one question per program and pair, from the rows that differ with one listed course", () => {
  const qs = Q.mapQuestions(impact);
  assert.deepEqual(qs.map((q) => [q.id, q.students]), [
    ["map|MS-DA|90-711|90-777", ["test0301", "test0302"]],
    ["map|MS-DA|EXEMPT:90-711|90-777", ["test0303"]],
  ]);
  assert.deepEqual(qs[0].options, [
    { id: "sheet", label: "They take 90-711 instead of 90-777" },
    { id: "map", label: "They take 90-777. The 90-711 placements are not used." },
  ]);
  assert.deepEqual(qs[1].options.map((o) => o.label), ["They are exempt from 90-777 too", "They take 90-777"]);
  assert.equal(qs[0].fingerprint, Q.fnv1a("test0301\ntest0302"));
  assert.notEqual(Q.mapQuestions(impact.slice(1))[0].fingerprint, qs[0].fingerprint, "a student more or less asks again");
});

test("applySheetAnswers writes each answer as a Master mark; the same object when nothing applies", () => {
  const ds = dataset();
  assert.equal(Q.applySheetAnswers(ds, { questions: [unreadable()], answers: [] }), ds);
  assert.equal(Q.applySheetAnswers(ds, { questions: [unreadable()], answers: [answer(unreadable(), "not_listed")] }), ds, "not on the sheet writes nothing");
  assert.equal(Q.applySheetAnswers(ds, null), ds);
  const map = Q.mapQuestions(impact);
  const qs = [unreadable(), disagree(), other(), ...map];
  const out = (answers) => Q.applySheetAnswers(dataset(), { questions: qs, answers });
  const a = out([answer(qs[0], "takes:90-707"), answer(qs[1], "exempt"), answer(qs[2], "instead:90-711:95-703"), answer(map[0], "map"), answer(map[1], "sheet")]);
  assert.deepEqual(a.placements, {
    test006: { "course_90-707": "90-707" },
    test001: { "course_90-711": "EXEMPT" },
    test009: { "course_90-711": "95-703" },
    test0301: { "course_90-711": "90-777" },
    test0302: { "course_90-711": "90-777" },
    test0303: { "course_90-777": "EXEMPT" },
  });
  assert.deepEqual(a.exemptions, { test001: ["90-711"], test0303: ["90-777"] });
  const b = out([answer(map[0], "sheet"), answer(map[1], "map")]);
  assert.deepEqual(b.placements, { test0301: { "course_90-777": "90-711" }, test0302: { "course_90-777": "90-711" } }, "an EXEMPT row answered 'map' writes nothing");
  assert.deepEqual(dataset().placements, {}, "the dataset passed in is never changed");
});

test("scripts/live_setb.py apply_sheet_answers and map_questions write the same as the browser", () => {
  const map = Q.mapQuestions(impact);
  const qs = [unreadable(), disagree(), other(), ...map];
  const cases = [
    { [qs[0].id]: "takes:90-707", [qs[1].id]: "exempt", [qs[2].id]: "instead:90-711:95-703", [map[0].id]: "map", [map[1].id]: "sheet" },
    { [qs[0].id]: "exempt", [qs[1].id]: "takes:90-711", [map[0].id]: "sheet", [map[1].id]: "map" },
    { [qs[0].id]: "not_listed" },
  ];
  const code = `import json, sys
sys.path.insert(0, "scripts")
import live_setb as L
from scheduler.models import Dataset
data = json.load(sys.stdin)
out = []
for answers in data["cases"]:
    ds = Dataset(sections={}, students={}, programs={}, exemptions={}, placements={})
    L.apply_sheet_answers(ds, data["questions"], answers)
    out.append({"placements": ds.placements, "exemptions": {k: sorted(v) for k, v in ds.exemptions.items()}})
snake = [dict(r, andrew_id=r["andrewId"], curriculum_wins=r["curriculumWins"], master_wins=r["masterWins"]) for r in data["impact"]]
mq = L.map_questions(snake)
print(json.dumps({"applied": out, "map": [[q["id"], q["students"], q["fingerprint"]] for q in mq]}))`;
  const toPy = (q) => (q.kind === "map" ? q : { ...q, andrew_id: q.andrewId });
  const r = spawnSync(python, ["-c", code], {
    input: JSON.stringify({ questions: qs.map(toPy).map((q) => ({ ...q, andrew_id: q.andrewId })), cases, impact }),
    encoding: "utf8",
    env: { ...process.env, PYTHONUTF8: "1" },
  });
  assert.equal(r.status, 0, r.stderr);
  const py = JSON.parse(r.stdout);
  const ts = cases.map((answers) => {
    const d = Q.applySheetAnswers(dataset(), { questions: qs, answers: Object.entries(answers).map(([id, a]) => answer(qs.find((q) => q.id === id), a)) });
    const exemptions = Object.fromEntries(Object.entries(d.exemptions).map(([k, v]) => [k, [...v].sort()]));
    return { placements: d.placements ?? {}, exemptions };
  });
  assert.deepEqual(py.applied, ts);
  assert.deepEqual(py.map, map.map((q) => [q.id, q.students, q.fingerprint]));
});

test("an answer for a program that lists one course of the set (MS-DA, 90-777) is written against that course too; Python the same", () => {
  // the build plan 3.1 and 3.5: a waiver gives no course from the set, and an answer naming another member replaces
  // the listed course. Before 2026-11-20 review, an "Exempt from Statistics" answer on a 90-711 cell still placed 90-777.
  const msda = () => ({
    v: 1, sections: [],
    students: [{ andrewId: "test0501", program: "MS-DA" }, { andrewId: "test0502", program: "MSPPM" }, { andrewId: "test0503", program: "MS-DA" }],
    programs: [
      { name: "MS-DA", coreCourses: ["90-777"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" },
      { name: "MSPPM", coreCourses: STATS, coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" },
    ],
    exemptions: {}, placements: {},
    placementGroups: [{ id: "stats", courses: STATS, programs: [] }],
  });
  const q = (aid) => ({ ...unreadable(), id: `${aid}|90-707+90-711+90-777`, andrewId: aid, cells: [{ ...unreadable().cells[0], why: "words", named: "" }] });
  // a disagreement where the exempt cell is not the first one: the exempt answer marks the exempt cell's course
  const dis = {
    ...disagree(), id: "test0503|90-707+90-711+90-777", andrewId: "test0503",
    cells: [
      { sheet: "Students", row: 5, course: "90-711", read: "placement", value: "90-711", section: "A", why: "", named: "" },
      { sheet: "90777 exemptions", row: 3, course: "90-777", read: "exempt", value: "EXEMPT", section: "", why: "", named: "" },
    ],
  };
  const qs = [q("test0501"), q("test0502"), dis];
  const cases = [
    { [qs[0].id]: "exempt", [qs[1].id]: "exempt", [dis.id]: "exempt" },
    { [qs[0].id]: "takes:90-711", [qs[1].id]: "takes:90-711", [dis.id]: "takes:90-711" },
    { [qs[0].id]: "takes:90-777" },
  ];
  const ts = cases.map((answers) => {
    const d = Q.applySheetAnswers(msda(), { questions: qs, answers: Object.entries(answers).map(([id, a]) => answer(qs.find((x) => x.id === id), a)) });
    return { placements: d.placements ?? {}, exemptions: Object.fromEntries(Object.entries(d.exemptions).map(([k, v]) => [k, [...v].sort()])) };
  });
  assert.deepEqual(ts[0].placements, {
    test0501: { "course_90-711": "EXEMPT", "course_90-777": "EXEMPT" },
    test0502: { "course_90-711": "EXEMPT" },
    test0503: { "course_90-777": "EXEMPT" },
  }, "exempt: MS-DA's 90-777 is exempt too; MSPPM (the set is its group) unchanged; the exempt cell's course");
  assert.deepEqual(ts[1].placements, {
    test0501: { "course_90-711": "90-711", "course_90-777": "90-711" },
    test0502: { "course_90-711": "90-711" },
    test0503: { "course_90-711": "90-711", "course_90-777": "90-711" },
  }, "takes 90-711: 90-711 replaces MS-DA's 90-777");
  assert.deepEqual(ts[2].placements, { test0501: { "course_90-777": "90-777" } });
  const code = `import json, sys
sys.path.insert(0, "scripts")
import live_setb as L
from scheduler.models import Dataset, PlacementGroup, Program, Student
data = json.load(sys.stdin)
out = []
required = []
for answers in data["cases"]:
    ds = Dataset(sections={}, students={s["andrewId"]: Student(s["andrewId"], s["program"]) for s in data["students"]},
                 programs={p["name"]: Program(p["name"], core_courses=list(p["coreCourses"])) for p in data["programs"]},
                 exemptions={}, placements={}, placement_groups=[PlacementGroup("stats", tuple(data["stats"]))])
    L.apply_sheet_answers(ds, data["questions"], answers)
    out.append({"placements": ds.placements, "exemptions": {k: sorted(v) for k, v in ds.exemptions.items()}})
    required.append({a: ds.required_courses(a) for a in ("test0501", "test0503")})
print(json.dumps({"applied": out, "required": required}))`;
  const d0 = msda();
  const r = spawnSync(python, ["-c", code], {
    input: JSON.stringify({ questions: qs.map((x) => ({ ...x, andrew_id: x.andrewId })), cases, students: d0.students, programs: d0.programs, stats: STATS }),
    encoding: "utf8",
    env: { ...process.env, PYTHONUTF8: "1" },
  });
  assert.equal(r.status, 0, r.stderr);
  const py = JSON.parse(r.stdout);
  assert.deepEqual(py.applied, ts);
  assert.deepEqual(py.required, [
    { test0501: [], test0503: [] },
    { test0501: ["90-711"], test0503: ["90-711"] },
    { test0501: ["90-777"], test0503: ["90-777"] },
  ], "the build requires nothing from the set after a waiver, and 90-711 (not 90-777) after 'takes 90-711'");
});

test("datasetForBuild applies the answers before the picks: an answered student is never reached by a pick", () => {
  const item = { id: "MSPPM|90-707+90-711+90-777", program: "MSPPM", courses: STATS, options: STATS.map((c) => ({ course: c, title: "" })), sources: [] };
  // an override (2026-11-21: a pick saved under the old "which default" question has no mark and never applies)
  const pick = { itemId: item.id, program: "MSPPM", courses: STATS, pick: "90-711", decidedBy: "e", decidedAt: "t", scope: "item", override: true };
  const notListed = { ...unreadable(), id: "test009|90-707+90-711+90-777", andrewId: "test009" };
  const sheet = { questions: [disagree(), notListed], answers: [answer(disagree(), "exempt"), answer(notListed, "not_listed")] };
  const out = datasetForBuild(dataset(), { roomCaps: [] }, undefined, { items: [item], decisions: [pick], sheet });
  assert.deepEqual(out.placements.test001, { "course_90-711": "EXEMPT" }, "answered exempt: the 90-711 pick does not reach them");
  assert.equal(out.placements.test009[out.placementGroups.find((g) => g.courses.join() === STATS.join()).id], "90-711", "not on the sheet: the pick reaches them");
});

test("SheetQuestionsPendingError says how many questions wait, in the server's words", () => {
  assert.equal(new SheetQuestionsPendingError(1).message, "1 question about the exemptions sheet needs you before building. Answer it on the Upload page first.");
  assert.equal(new SheetQuestionsPendingError(3).message, "3 questions about the exemptions sheet need you before building. Answer them on the Upload page first.");
});

test("the panel's words: a reason per cell, plain and without the cell's text", () => {
  assert.equal(Q.cellReason({ why: "two_courses", named: "", course: "90-711" }), "The cell names two courses.");
  assert.equal(Q.cellReason({ why: "other_course", named: "95-703", course: "90-711" }), "The cell says exempt from 95-703, which is not part of 90-711's requirement.");
  assert.equal(Q.cellReason({ why: "blank", named: "", course: "90-711" }), "The student is listed on this tab, but the cell is blank.");
  assert.equal(Q.sheetName("Students"), "the Students tab");
  assert.equal(Q.cellSays({ read: "placement", value: "90-711" }), "takes 90-711");
  // review (2026-11-21): an exempt cell naming another course of the cell says which
  assert.equal(Q.cellSays({ read: "exempt", value: "EXEMPT", named: "90-707", course: "90-711" }), "exempt from 90-707");
  assert.equal(Q.cellSays({ read: "exempt", value: "EXEMPT", named: "90-711", course: "90-711" }), "exempt");
  assert.equal(Q.cellSays({ read: "exempt", value: "EXEMPT" }), "exempt");
});

test("foldSheetRows folds a long group by tab and reason, in plain words", () => {
  const blank = (i) => ({ ...unreadable(), id: `b${i}|90-711`, andrewId: `b${i}`, cells: [{ sheet: "90711 exemptions", row: i + 2, course: "90-711", read: "unreadable", value: "", section: "", why: "blank", named: "" }] });
  const rows = [...Array.from({ length: 110 }, (_, i) => blank(i)), unreadable(), other()];
  const folds = Q.foldSheetRows(rows);
  assert.deepEqual(folds.map((f) => [f.title, f.rows.length]), [
    ["90711 exemptions: 110 cells. The student is listed on this tab, but the cell is blank.", 110],
    ["The Students tab: 1 cell. The cell names two courses.", 1],
    ["90711 exemptions: 1 cell. The cell says exempt from 95-703, which is not part of 90-711's requirement.", 1],
  ]);
  const dis = { ...disagree(), cells: [disagree().cells[1], { ...disagree().cells[1], row: 9, read: "placement", value: "90-777" }] };
  assert.deepEqual(Q.foldSheetRows([disagree(), dis]).map((f) => f.title), ["The Students tab and 90711 exemptions: 1 question", "90711 exemptions, two rows: 1 question"]);
  assert.equal(Q.FOLD_AFTER, 10);
});

test("History says a sheet answer in plain words, not its ids", () => {
  assert.equal(Q.questionWords("x00000005|90-707+90-711"), "x00000005, 90-707 or 90-711");
  assert.equal(Q.answerWords("x00000005|90-707+90-711", "instead:90-711:90-707"), "takes 90-707 instead of 90-711");
  assert.equal(Q.answerWords("x00000005|90-707+90-711", "takes:90-711"), "takes 90-711");
  assert.equal(Q.answerWords("x00000005|90-707+90-711", "exempt"), "exempt");
  assert.equal(Q.answerWords("x00000005|90-707+90-711", "not_listed"), "not on the sheet");
  assert.equal(Q.questionWords("map|MS-DA|90-711|90-777"), "MS-DA: 90-711 against 90-777");
  assert.equal(Q.answerWords("map|MS-DA|90-711|90-777", "sheet"), "the placed course (90-711)");
  assert.equal(Q.answerWords("map|MS-DA|90-711|90-777", "map"), "the listed course (90-777)");
  assert.equal(Q.questionWords("map|MS-DA|EXEMPT:90-711|90-777"), "MS-DA: Exempt under 90-711 against 90-777");
  assert.equal(Q.answerWords("map|MS-DA|EXEMPT:90-711|90-777", "sheet"), "exempt from 90-777 too");
  assert.equal(Q.questionWords("x00000006|sheet:Placements"), "x00000006, Placements");
});

test("Upload syncs the Curriculum map questions when the check answers, and Open Build settings waits for them", async () => {
  const map = Q.mapQuestions(impact);
  assert.equal(Q.mapSignature([unreadable(), ...map]), Q.mapSignature([...map].reverse()), "only map questions, in id order");
  assert.notEqual(Q.mapSignature(map), Q.mapSignature(Q.mapQuestions(impact.slice(1))), "a student more or less differs");
  assert.equal(Q.mapSignature(null), "");
  const { readFileSync } = await import("node:fs");
  const page = readFileSync(new URL("../app/(app)/upload/page.tsx", import.meta.url), "utf8");
  assert.match(page, /const checkedMap = useMemo\(\(\) => \(result\?\.ok && result\.dataset \? mapQuestions\(result\.placementImpact\) : \[\]\), \[result\]\);/, "the check's map questions");
  assert.match(page, /if \(!canEdit \|\| !checkedMap\.length \|\| storedMapSig === null \|\| mapSignature\(checkedMap\) === storedMapSig\) return;\s+let live = true;\s+void api\.syncSheetQuestions\(term\.id, checkedMap, \["map"\]\)/, "synced when they differ from the stored ones");
  // review of PR 170: a refusal of that sync (the list too large to save) is said at once, where Upload says its other
  // sync problems (setError), and so (round 6) is its time limit: api.ts turns a request with no answer in 90 seconds
  // into an ApiError (status 0, code "timeout") whose words say it may still have saved. A request that failed with no
  // answer before its time limit (fetch failed: offline, a dropped connection) stays quiet (Build syncs again). The
  // effect's own lines, run with api.ts's own errors: a refusal, no one signed in (round 7: api.ts's 401 before it
  // asks, "Sign in first."; a change that hid it passed), a closed term's 409 and a server's 500 and 503 (round 8: a
  // change that hid either passed), the time limit, then a fetch that failed
  const { stripTypeScriptTypes } = await import("node:module");
  const start = page.indexOf("    if (!canEdit || !checkedMap.length || storedMapSig === null || mapSignature(checkedMap) === storedMapSig) return;");
  const end = page.indexOf("  }, [canEdit, checkedMap, storedMapSig, term.id, setChoiceState]);", start);
  assert.ok(start > 0 && end > start, "the effect is where it was");
  const body = stripTypeScriptTypes(`function effect() {\n${page.slice(start, end)}\n}`).replace(/^function effect\(\) \{\n/, "").replace(/\n\}\s*$/, "");
  const { ApiError, TIMEOUT_MESSAGE, abortedError } = await import("./api.ts");
  const TOO_LARGE = "The 380 Curriculum map questions and the 520 questions about exemptions sheet cells already saved are too large to save together. The questions saved before stay as they are. Fix the Master sheet or the Curriculum map so fewer questions come up, then convert again.";
  // the fetch the time limit cut off: request() hands its failure to abortedError with the call's own signal
  const limit = AbortSignal.abort(new DOMException("The operation timed out.", "TimeoutError"));
  const timedOut = abortedError(limit.reason, limit);
  assert.ok(timedOut instanceof ApiError);
  assert.deepEqual([timedOut.message, timedOut.status, timedOut.code], ["The server didn't answer in time; it may still have saved. Refresh to check.", 0, "timeout"]);
  assert.equal(TIMEOUT_MESSAGE, timedOut.message);
  // no one signed in: api.ts's request() throws this before it sends anything
  assert.match(readFileSync(new URL("./api.ts", import.meta.url), "utf8"), /async function request<R>\([^)]*\): Promise<R> \{\s+const auth = firebaseAuth\(\);\s+await auth\.authStateReady\(\);\s+const user = auth\.currentUser;\s+if \(!user\) throw new ApiError\("Sign in first\.", 401\);/);
  const signedOut = new ApiError("Sign in first.", 401);
  // a closed term (firebaseAdmin.ts requireTermAccess), and the server's own failure and its daily limit
  const CLOSED = "This term is final; it can't be changed.";
  const BROKE = "Something went wrong (ref 0a1b2c3d).";
  const { QUOTA_MESSAGE: QUOTA } = await import("./quota-text.ts");
  assert.match(readFileSync(new URL("./firebaseAdmin.ts", import.meta.url), "utf8"), /throw new HttpError\(409, `This term is \$\{term\.status\}; it can't be changed\.`\);/);
  for (const [failure, shown] of [
    [new ApiError(TOO_LARGE, 400), [TOO_LARGE]],
    [signedOut, ["Sign in first."]],
    [new ApiError(CLOSED, 409), [CLOSED]],
    [new ApiError(BROKE, 500), [BROKE]],
    [new ApiError(QUOTA, 503), [QUOTA]],
    [timedOut, [TIMEOUT_MESSAGE]],
    [new TypeError("Failed to fetch"), []],
  ]) {
    const errors = [];
    const states = [];
    const api = { ApiError, syncSheetQuestions: async () => { throw failure; } };
    const effect = new Function("api", "canEdit", "checkedMap", "storedMapSig", "mapSignature", "term", "setChoiceState", "setError", body);
    effect(api, true, map, "stored", () => "checked", { id: "t1" }, (x) => states.push(x), (e) => errors.push(e));
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual([errors, states], [shown, []], failure.message);
  }
  assert.match(page, /const \{ sheetWaiting \} = await saveDatasetFrom\(result, prepared\);\s+(\/\/[^\n]*\n\s+)*if \(sheetWaiting\) \{\s+setBusy\(null\);\s+setNote\(SHEET_STEP_NOTE\);\s+return;\s+\}\s+router\.push\("\/run"\);/, "Open Build settings stays on Upload while a question waits");
});


test("review (2026-11-21): an exempt cell that names another course of the cell marks that course; Python the same", () => {
  // "Exempt from 90-707" on the 90711 tab is an exemption from 90-707 (school_bundle.mark_course): an "exempt" answer to
  // a disagreement holding it marks 90-707, never 90-711
  const q = {
    ...disagree(),
    cells: [
      { sheet: "Students", row: 2, course: "90-711", read: "placement", value: "90-711", section: "A", why: "", named: "" },
      { sheet: "90711 exemptions", row: 2, course: "90-711", read: "exempt", value: "EXEMPT", section: "", why: "", named: "90-707" },
    ],
    options: [{ id: "takes:90-711", label: "Takes 90-711" }, { id: "exempt", label: "Exempt from 90-707" }],
  };
  const d = Q.applySheetAnswers(dataset(), { questions: [q], answers: [answer(q, "exempt")] });
  assert.deepEqual(d.placements, { test001: { "course_90-707": "EXEMPT" } });
  assert.deepEqual(d.exemptions, { test001: ["90-707"] });
  const code = `import json, sys
sys.path.insert(0, "scripts")
import live_setb as L
from scheduler.models import Dataset
data = json.load(sys.stdin)
ds = Dataset(sections={}, students={}, programs={}, exemptions={}, placements={})
L.apply_sheet_answers(ds, [data["q"]], {data["q"]["id"]: "exempt"})
print(json.dumps({"placements": ds.placements, "exemptions": {k: sorted(v) for k, v in ds.exemptions.items()}}))`;
  const r = spawnSync(python, ["-c", code], { input: JSON.stringify({ q: { ...q, andrew_id: q.andrewId } }), encoding: "utf8", env: { ...process.env, PYTHONUTF8: "1" } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { placements: d.placements, exemptions: d.exemptions });
});

test("review (2026-11-21): a question whose exempt answer names one course of several says the Build page decides the rest", () => {
  assert.equal(
    Q.exemptOptionNote(unreadable()),
    "An exemption names one course of Statistics. Whether the student then takes another of its courses is that requirement's answer on the Build page (2. Policies).",
  );
  assert.equal(Q.exemptOptionNote({ ...unreadable(), courses: ["95-703"], label: "95-703" }), "", "one course: exempt is no course");
  assert.equal(Q.exemptOptionNote({ ...unreadable(), options: [{ id: "takes:90-711", label: "Takes 90-711" }] }), "", "no exempt answer offered");
  assert.equal(Q.exemptOptionNote(Q.mapQuestions(impact)[0]), "");
  assert.ok(!Q.exemptOptionNote(unreadable()).includes("\u2014"));
});

test("review (2026-11-21): the exempt answer is worded for the student's own program; one course listed keeps the requirement's name and gets no Build-page note", () => {
  const program = (name, coreCourses) => ({ name, coreCourses, coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" });
  const ds = {
    v: 1,
    sections: [],
    students: [{ andrewId: "test006", program: "MSPPM" }, { andrewId: "test003", program: "MS-DA" }, { andrewId: "test004", program: "MISM" }],
    programs: [program("MSPPM", STATS), program("MS-DA", ["90-777", "95-791"]), program("MISM", ["95-703"])],
    exemptions: {},
    placements: {},
    placementGroups: [{ id: "stats", courses: STATS, programs: ["MSPPM"] }],
  };
  // the convert names the course it marks (school_bundle._exempt_words): the 90711 tab's course
  const q = (aid) => unreadable({ id: `${aid}|90-707+90-711+90-777`, andrewId: aid, options: [{ id: "exempt", label: "Exempt from 90-711" }, ...unreadable().options.slice(1)] });
  const NOTE = Q.exemptOptionNote(unreadable());
  // MS-DA lists 90-777 alone: "exempt" is no Statistics course, and the Build page asks nothing (a single-course requirement)
  assert.equal(Q.exemptOptionNote(q("test003"), ds), "");
  assert.equal(Q.exemptOptionLabel(q("test003"), "Exempt from 90-711", ds), "Exempt from Statistics");
  const applied = Q.applySheetAnswers(ds, { questions: [q("test003")], answers: [answer(q("test003"), "exempt")] });
  assert.deepEqual([...applied.exemptions.test003].sort(), ["90-711", "90-777"], "the answer waives the one course MS-DA lists too");
  // MSPPM has its own cell: the course is named and the Build page's answer decides
  assert.equal(Q.exemptOptionNote(q("test006"), ds), NOTE);
  assert.equal(Q.exemptOptionLabel(q("test006"), "Exempt from 90-711", ds), "Exempt from 90-711");
  // MISM lists none of the courses: no Build-page note either, and the convert's words
  assert.equal(Q.exemptOptionNote(q("test004"), ds), "");
  assert.equal(Q.exemptOptionLabel(q("test004"), "Exempt from 90-711", ds), "Exempt from 90-711");
  // no dataset known yet: the convert's words and the note, as before
  assert.equal(Q.exemptOptionNote(q("test003")), NOTE);
  assert.equal(Q.exemptOptionLabel(q("test003"), "Exempt from 90-711"), "Exempt from 90-711");
  // the panel words the option and the note with Upload's dataset
  const panel = readFileSync(new URL("../components/SheetQuestionsPanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /id === "exempt" \? exemptOptionLabel\(q, label, dataset\) : label/);
  assert.match(panel, /\{exemptOptionNote\(q, dataset\) && <p className="tiny muted">\{exemptOptionNote\(q, dataset\)\}<\/p>\}/);
  const upload = readFileSync(new URL("../app/(app)/upload/page.tsx", import.meta.url), "utf8");
  assert.match(upload, /<SheetQuestionsPanel[^>]*dataset=\{shownDataset\}/);
});

test("review (2026-11-21): Upload's course choices count a pick's students with the sheet answers in, as the build applies them", async () => {
  // test006's unreadable stats cell answered "Exempt" on Upload: the build applies the answer before the picks
  // (datasetForBuild), so a pick never reaches test006 and the panel's count leaves them out too
  const { choiceImpact } = await import("./choices.ts");
  const item = { id: "MSPPM|90-707+90-711+90-777", program: "MSPPM", courses: STATS, options: [], sources: [] };
  const q = unreadable();
  const raw = dataset();
  assert.equal(choiceImpact(raw, item).affected, 3, "the raw dataset counts every MSPPM student");
  const answered = Q.applySheetAnswers(raw, { questions: [q], answers: [answer(q, "exempt")] });
  assert.equal(choiceImpact(answered, item).affected, 2);
  const upload = readFileSync(new URL("../app/(app)/upload/page.tsx", import.meta.url), "utf8");
  assert.match(upload, /const choicesDataset = useMemo\(\(\) => \(shownDataset \? applySheetAnswers\(shownDataset, choices\.state\.sheet\) : null\)/);
  assert.match(upload, /<ChoicesPanel[\s\S]{0,200}dataset=\{choicesDataset\}/);
});

test("review of PR 170: the questions are one document; a list one byte over the most is refused in plain words, never cut", async () => {
  const F = await import("./sheet-size-fixture.mjs");
  const { FIRESTORE_DOC_LIMIT, firestoreDocSize } = await import("./firestore-size.ts");
  const { Timestamp } = await import("firebase-admin/firestore");
  assert.equal(Q.MAX_SHEET_BYTES, 1_048_576 - 1024);
  const cells = Q.cleanSheetQuestions(Array.from({ length: 300 }, (_, i) => F.cellQuestion(i + 1)));
  const fitting = F.mapQuestionsOfBytes(Q.MAX_SHEET_BYTES - Q.sheetBytes(cells));
  const overBy1 = F.mapQuestionsOfBytes(Q.MAX_SHEET_BYTES - Q.sheetBytes(cells) + 1);
  const fits = [...cells, ...fitting];
  const over = [...cells, ...overBy1];
  assert.equal(Q.sheetBytes(fits), Q.MAX_SHEET_BYTES);
  assert.equal(Q.sheetTooLarge(fits, ["map"]), "", "exactly the most fits");
  assert.equal(Q.sheetBytes(over), Q.MAX_SHEET_BYTES + 1);
  const n = overBy1.length;
  const tail = " The questions saved before stay as they are. Fix the Master sheet or the Curriculum map so fewer questions come up, then convert again.";
  assert.equal(Q.sheetTooLarge(over, ["map"]), `The ${n} Curriculum map questions and the 300 questions about exemptions sheet cells already saved are too large to save together.${tail}`);
  assert.equal(Q.sheetTooLarge(over, ["unreadable", "disagree"]), `The 300 questions about exemptions sheet cells and the ${n} Curriculum map questions already saved are too large to save together.${tail}`);
  assert.equal(Q.sheetTooLarge(over, ["unreadable", "disagree", "map"]), `The 300 questions about exemptions sheet cells and ${n} Curriculum map questions are too large to save.${tail}`);
  assert.equal(Q.sheetTooLarge(over, []), `The 300 questions about exemptions sheet cells and ${n} Curriculum map questions already saved are too large to save again.${tail}`);
  assert.equal(over.length, 300 + n, "the list is refused whole: nothing is dropped from it");
  // the 1 KiB left: the document's other fields at their largest, as a sync writes them and as a new term's copy does
  const id = "T".repeat(64); // the longest term id (firebaseAdmin.ts isId)
  const email = `${"e".repeat(300)}@example.edu`; // longer than any address
  const lastSync = { kept: 1000, reopened: 1000, dropped: 1000, at: new Date().toISOString() };
  const synced = firestoreDocSize(`terms/${id}/choices/sheet`, { questions: fits, syncedBy: email, syncedAt: Timestamp.now(), lastSync });
  const copied = firestoreDocSize(`terms/${id}/choices/sheet`, { questions: fits, syncedBy: email, syncedAt: Timestamp.now(), copiedFrom: id, lastSync: null });
  assert.ok(synced <= FIRESTORE_DOC_LIMIT, `a synced document of ${synced} bytes`);
  assert.ok(copied <= FIRESTORE_DOC_LIMIT, `a copied document of ${copied} bytes`);
});
