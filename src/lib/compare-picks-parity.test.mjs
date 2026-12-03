// node --test src/lib/compare-picks-parity.test.mjs: ONE "what a pick writes" in two languages. choices.ts applyChoices
// is what the app builds on; scripts/compare_fill_by_seats.py apply_picks is its Python port, used by that script's
// figures, the engine profile, scripts/verify/balance_capacity.py and the demo-build test. Review (2026-11-21, round 4):
// the port had drifted (it read a Master placement under the group's id only, while a convert has kept every Master
// cell as a course mark since 2026-11-05; it took the first group with the same courses; it added only the picked
// course for a program that lists none of them), so the script printed figures from picks the app never writes: on the synthetic
// Set B term, 3411 placed and 308 unplaced for "first option" where the same script with the right writes builds 3647
// and 72 (the app itself also locks the Master placements first and builds 3761 and 9). Both are run here on
// the same cases, through the real modules, and must write the same dataset. Synthetic ids only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";

const { applyChoices, FILL_BY_SEATS, NEITHER } = await import("./choices.ts");
const { camelKeys, snakeKeys } = await import("./wire-keys.ts");

const python = existsSync(".venv/bin/python") ? ".venv/bin/python" : existsSync(".venv/Scripts/python.exe") ? ".venv/Scripts/python.exe" : "python";
const PORT = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("compare_fill_by_seats", "scripts/compare_fill_by_seats.py")
cmp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cmp)
print(json.dumps([cmp.apply_picks(c["dataset"], c["items"], lambda item, picks=c["picks"]: picks.get(item["id"]))
                  for c in json.load(sys.stdin)]))
`;

const program = (name, coreCourses) => ({ name, core_courses: coreCourses, core_unit_target: 12, elective_units: 0, advisor_emails: "", director_emails: "" });
const item = (prog, courses, off = []) => ({
  id: `${prog}|${[...courses].sort().join("+")}`,
  program: prog,
  courses,
  options: courses.map((course) => ({ course, title: "", ...(off === null ? {} : { available: !off.includes(course) }) })),
  sources: [],
});
/** A wire dataset (snake_case, as the validate op answers it). */
const dataset = (programs, students, groups, placements = {}, exemptions = {}) => ({
  v: 1,
  sections: [],
  students: students.map(([andrew_id, prog]) => ({ andrew_id, program: prog, name: "" })),
  programs,
  exemptions,
  placements,
  placement_groups: groups,
});
const group = (id, courses, programs) => ({ id, courses, programs });

const STATS = ["90-707", "90-711", "90-777"];
const PY = ["90-819", "95-888"];
const ppm = () => dataset(
  [program("PPM", ["90-707", "90-711", "95-703"])],
  ["zz01", "zz02", "zz03", "zz04", "zz05", "zz06", "zz07", "zz08"].map((a) => [a, "PPM"]).concat([["zz09", "MAM"]]),
  [group("ppm_stats", ["90-707", "90-711"], ["PPM"])],
  {
    zz01: { "course_90-711": "90-711" }, // the Master placed them: a course mark, as every convert since 2026-11-05
    zz02: { "course_90-707": "EXEMPT" }, // an EXEMPT cell kept as a mark, with no exemption row
    zz03: { "course_90-707": "95-999" }, // a replacement under a course of the choice
    zz04: { "course_90-711": "  " }, // a blank mark settles nothing
    zz05: { ppm_stats: "90-711" }, // a placement under the group's id (an older convert)
    zz06: { ppmStats: "90-711" }, // the same, camel-cased by an older wire format
    zz07: { "course_95-703": "95-703" }, // a mark under another course
  },
  { zz08: ["90-711"] },
);
const twoOrders = () => dataset(
  [program("AAA", ["90-707", "90-711"]), program("BBB", ["90-711", "90-707"])],
  [["zz01", "AAA"], ["zz02", "BBB"]],
  [group("choice_AAA_0", ["90-707", "90-711"], ["AAA"]), group("choice_BBB_1", ["90-711", "90-707"], ["BBB"])],
);
const overlap = () => dataset(
  [program("MSISPM", ["90-711", "90-777", "90-812", "95-888"]), program("MSPPM", STATS)],
  [["zz01", "MSISPM"], ["zz02", "MSPPM"]],
  [group("choice_MSPPM_0", STATS, ["MSPPM"]), group("choice_MSISPM_1", ["90-711", "90-777"], ["MSISPM"]), group("choice_MSISPM_2", ["90-812", "95-888"], ["MSISPM"])],
);
const conflictSheetsOnly = (cores) => dataset(
  [program("HCA", cores)],
  [["zz01", "HCA"], ["zz02", "HCA"], ["zz03", "HCA"]],
  [group("or_hca_90819_or_95888_or", PY, ["HCA"])],
  { zz01: { "course_95-888": "EXEMPT" }, zz02: { "course_95-888": "95-888" } },
  { zz01: ["95-888"] },
);
const noGroups = () => {
  const ds = dataset([program("A-PROGRAM-WITH-A-VERY-LONG-NAME", ["94-700"])], [["zz01", "A-PROGRAM-WITH-A-VERY-LONG-NAME"]], []);
  delete ds.placements;
  delete ds.placement_groups;
  return ds;
};

const pickAll = (items, pick) => Object.fromEntries(items.map((i) => [i.id, pick === "first" ? i.courses[0] : pick === "last" ? i.courses.at(-1) : pick]));
/** [name, wire dataset, items, picks by item id (a missing id = no override for that choice)]. */
const CASES = [];
const each = (name, ds, items, kinds = ["first", "last", FILL_BY_SEATS, NEITHER]) => {
  for (const kind of kinds) CASES.push([`${name}: ${kind === "first" ? "first course" : kind === "last" ? "last course" : kind}`, ds(), items, pickAll(items, kind)]);
};
each("Master marks and placements settle a student", ppm, [item("PPM", ["90-707", "90-711"])]);
each("another program's choice on the same dataset", ppm, [item("MAM", ["90-707", "90-711"])]);
each("the same courses in another order: each program's own group", twoOrders, [item("AAA", ["90-707", "90-711"]), item("BBB", ["90-711", "90-707"])]);
each("a choice that overlaps the program's own cell: no second group", overlap, [item("MSISPM", STATS), item("MSISPM", ["90-812", "95-888", "90-819"])]);
each("the program's own choice next to it", overlap, [item("MSISPM", ["90-711", "90-777"]), item("MSPPM", STATS)]);
each("Conflict Sheets only, the curriculum lists none", () => conflictSheetsOnly(["94-700"]), [item("HCA", PY)]);
each("Conflict Sheets only, the curriculum lists one", () => conflictSheetsOnly(["94-700", "95-888"]), [item("HCA", PY)]);
each("Conflict Sheets only, the curriculum lists both", () => conflictSheetsOnly(["94-700", "90-819", "95-888"]), [item("HCA", PY)]);
each("no group in the files: one is made, its id cut at 40 characters", noGroups, [item("A-PROGRAM-WITH-A-VERY-LONG-NAME", ["95-888", "95-889"])]);
each("the first course has no section this term", ppm, [item("PPM", ["90-707", "90-711"], ["90-707"])]);
each("no option has a section this term", ppm, [item("PPM", ["90-707", "90-711"], ["90-707", "90-711"])]);
each("availability not known (an older convert)", ppm, [item("PPM", ["90-707", "90-711"], null)], ["first", FILL_BY_SEATS, NEITHER]);
CASES.push(["no override at all", ppm(), [item("PPM", ["90-707", "90-711"])], {}]);
CASES.push(["no override, a dataset with no groups", noGroups(), [item("A-PROGRAM-WITH-A-VERY-LONG-NAME", ["95-888", "95-889"])], {}]);
CASES.push(["an override on one choice of two", twoOrders(), [item("AAA", ["90-707", "90-711"]), item("BBB", ["90-711", "90-707"])], { "BBB|90-707+90-711": "90-707" }]);
CASES.push(["a pick that is not one of the courses", ppm(), [item("PPM", ["90-707", "90-711"])], { "PPM|90-707+90-711": "99-999" }]);

/** applyChoices on the wire dataset: every pick as the override the server saves (`override: true`). */
function app(ds, items, picks) {
  const decisions = items
    .filter((i) => picks[i.id] !== undefined)
    .map((i) => ({ itemId: i.id, program: i.program, courses: i.courses, pick: picks[i.id], decidedBy: "staff@example.edu", decidedAt: "2026-11-21T12:00:00Z", scope: "item", override: true }));
  return snakeKeys(applyChoices(camelKeys(ds), items, decisions));
}

const out = spawnSync(python, ["-c", PORT], {
  input: JSON.stringify(CASES.map(([, ds, items, picks]) => ({ dataset: ds, items, picks }))),
  encoding: "utf8",
  env: { ...process.env, PYTHONUTF8: "1" },
  maxBuffer: 1 << 26,
});

test("scripts/compare_fill_by_seats.py apply_picks writes what applyChoices writes, case by case", () => {
  assert.equal(out.status, 0, out.stderr);
  const port = JSON.parse(out.stdout);
  assert.equal(port.length, CASES.length);
  CASES.forEach(([name, ds, items, picks], i) => {
    const before = JSON.stringify(ds);
    assert.deepEqual(port[i], app(ds, items, picks), name);
    assert.equal(JSON.stringify(ds), before, `${name}: the dataset passed in is not changed`);
  });
});

test("the cases reach every rule of applyChoices (so the port is held to each)", () => {
  const written = (name) => {
    const [, ds, items, picks] = CASES.find(([n]) => n === name) ?? assert.fail(name);
    return app(ds, items, picks);
  };
  // a Master cell kept as a course mark, an EXEMPT mark, a replacement and both spellings of a group-id placement stay
  // as they are; a blank mark and a mark under another course settle nothing; the exempt student gets no pick
  const marks = written("Master marks and placements settle a student: first course").placements;
  assert.deepEqual(marks.zz01, { "course_90-711": "90-711" });
  assert.deepEqual(marks.zz02, { "course_90-707": "EXEMPT" });
  assert.deepEqual(marks.zz03, { "course_90-707": "95-999" });
  assert.deepEqual(marks.zz04, { "course_90-711": "  ", ppm_stats: "90-707" });
  assert.deepEqual(marks.zz05, { ppm_stats: "90-711" });
  assert.deepEqual(marks.zz06, { ppmStats: "90-711" });
  assert.deepEqual(marks.zz07, { "course_95-703": "95-703", ppm_stats: "90-707" });
  assert.equal(marks.zz08, undefined);
  // each program's own group
  assert.deepEqual(written("the same courses in another order: each program's own group: ANY").placement_groups.map((g) => [g.id, g.programs]), [["choice_AAA_0", ["AAA"]], ["choice_BBB_1", ["BBB"]]]);
  // never a second group of one cell
  assert.deepEqual(written("a choice that overlaps the program's own cell: no second group: ANY"), overlap());
  // every course of a choice the curriculum lists none of, for a course pick too
  assert.deepEqual(written("Conflict Sheets only, the curriculum lists none: first course").programs[0].core_courses, ["94-700", "90-819", "95-888"]);
  assert.deepEqual(written("Conflict Sheets only, the curriculum lists one: first course").programs[0].core_courses, ["94-700", "95-888", "90-819"]);
  // a pick that does not apply writes nothing
  assert.deepEqual(written("the first course has no section this term: first course"), ppm());
  assert.deepEqual(written("no option has a section this term: ANY"), ppm());
  assert.equal(written("no option has a section this term: NONE").placements.zz04.ppm_stats, "NONE");
  // a group made for a choice with none
  assert.equal(written("no group in the files: one is made, its id cut at 40 characters: ANY").placement_groups[0].id, "choice_A-PROGRAM-WITH-A-VERY-LONG-NAME_9");
});
