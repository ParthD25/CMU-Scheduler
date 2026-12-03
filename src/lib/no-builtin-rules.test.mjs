// node --test src/lib/no-builtin-rules.test.mjs — 2026-11-05 (the owner's rule: every term is read from its own
// files). Nothing in the app or the engine freezes a course or program rule in code: no built-in choice groups
// (KNOWN_PLACEMENT_GROUPS is gone from Python and TypeScript, and no fallback re-creates it), no list of course
// numbers and no set of program codes outside the program alias table. The scan reads every non-test .ts / .tsx / .py
// under src/, api/ and scheduler/ (fixtures and the synthetic workbook writers excluded) the way
// no-hardcoded-names.test.mjs does. The behaviour half: a dataset whose files gave no groups has none, a stored
// group id that no group of the dataset carries settles nothing, and the exemption reading never expands siblings.
// Python twin of the behaviours: tests/test_no_builtin_rules.py.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { groupsFor, groupState, requirementsOf, exemptCourses } = await import("./final-check.ts");
const { legacyGroupExemptions, legacyExemptionsLine, studentUnits } = await import("./units.ts");
const { applyChoices } = await import("./choices.ts");

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SCAN = ["src", "api", "scheduler"];
const SKIP_DIRS = new Set(["node_modules", ".next", ".venv", ".git", "__pycache__"]);
const CODE = /\.(ts|tsx|py)$/;
const TEST_FILE = /\.test\.[a-z]+$|fixture|_synth\.py$|\/synth\.py$/;

function walk(path, out) {
  const st = statSync(path);
  if (st.isDirectory()) {
    for (const name of readdirSync(path)) if (!SKIP_DIRS.has(name)) walk(join(path, name), out);
  } else if (CODE.test(path) && !TEST_FILE.test(path.split("\\").join("/"))) out.push(path);
  return out;
}
const rel = (f) => relative(ROOT, f).split("\\").join("/");
const files = SCAN.flatMap((p) => walk(join(ROOT, p), []));

/** The one file that may hold program codes: the alias table (MS / MS-DC / MS3 -> MSPPM, AIM and AIM-16). */
const ALIAS_FILES = new Set(["scheduler/program_aliases.py", "src/app/(app)/upload/school-workbooks.ts"]);
/** A list, tuple or set literal that opens with a course number: a hard-coded course list. */
const COURSE_LIST = /[[({]\s*["']\d{2}-\d{3}["']/;
/** A list, tuple or set literal that opens with a program code the project has known. */
const PROGRAM_LIST = /[[({]\s*["'](?:MSPPM|PPM|MISM|BIDA|MEIM|HCA|AIM|AIM-16|MS-DA|MSDA|MPM|MAM|MSISPM|MSHCPM|MS|MS3|MS-DC|MSDC)["']/;

/** Comments and docstrings blanked, newlines kept so a hit names its line. Docstrings go first: a `#` inside one
 *  ("issue #114") would otherwise eat its closing quotes. */
const blank = (m) => m.replace(/[^\n]/g, "");
const stripComments = (path, text) =>
  path.endsWith(".py")
    ? text.replace(/"""[\s\S]*?"""/g, blank).replace(/#[^\n]*/g, "")
    : text.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");

test("the scan reads the engine, the app and the API, never a test, a fixture or a synthetic writer", () => {
  assert.ok(files.length > 100, `${files.length} files`);
  for (const must of ["scheduler/models.py", "scheduler/school_bundle.py", "scheduler/ingest.py", "scheduler/engine.py", "src/lib/final-check.ts", "src/lib/choices.ts", "src/lib/build-schedule-seed.ts"]) {
    assert.ok(files.some((f) => rel(f) === must), `${must} is scanned`);
  }
  assert.ok(!files.some((f) => /synth|fixture|\.test\./.test(rel(f))));
});

test("KNOWN_PLACEMENT_GROUPS is gone from Python and TypeScript, and no built-in group id survives in code", () => {
  const hits = [];
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    for (const word of ["KNOWN_PLACEMENT_GROUPS", "ppm_stats", "ppm_econ", "da_hca_python", "ppmStats"]) {
      // a comment may still say what the old form looked like (choices.ts explains the camel-cased id); code may not
      if (stripComments(rel(f), text).includes(word)) hits.push(`${rel(f)}: ${word}`);
    }
  }
  assert.deepEqual(hits, []);
});

test("no list of course numbers and no set of program codes in code (the alias table aside)", () => {
  const hits = [];
  for (const f of files) {
    const path = rel(f);
    const shown = stripComments(path, readFileSync(f, "utf8"));
    shown.split("\n").forEach((line, i) => {
      if (COURSE_LIST.test(line)) hits.push(`${path}:${i + 1}: ${line.trim().slice(0, 120)}`);
      if (!ALIAS_FILES.has(path) && PROGRAM_LIST.test(line)) hits.push(`${path}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  assert.deepEqual(hits, [], "every course list and program set comes from the term's files");
  // the guard bites
  assert.ok(COURSE_LIST.test(`const STATS = ["90-707", "90-711"];`) && COURSE_LIST.test(`("90-707", "90-711")`));
  assert.ok(PROGRAM_LIST.test(`programs = {"MSPPM", "PPM"}`));
  assert.ok(!COURSE_LIST.test(`placeholder="95-703 or exact course name"`), "an example in a sentence is not a list");
});

const program = (name, coreCourses) => ({ name, coreCourses, coreUnitTarget: 36, electiveUnits: 0, advisorEmails: "", directorEmails: "" });
const sec = (course, units = 12) => ({ course, section: "A", title: course, units, mini: "F", meetings: [], capacity: 0, enrolled: 0 });
const STATS = { id: "choice_MSPPM_0", courses: ["90-707", "90-711", "90-777"], programs: ["MSPPM"] };

test("a dataset whose files gave no groups has none: every listed core is required, and a stored group id settles nothing", () => {
  const ds = {
    sections: ["90-707", "90-711", "90-777", "94-700"].map((c) => sec(c)),
    students: [{ andrewId: "s1", program: "MSPPM" }],
    programs: [program("MSPPM", ["90-707", "90-711", "90-777", "94-700"])],
    exemptions: {},
    // an older dataset's placement under a group id the files no longer carry, and the camel-cased spelling of it
    placements: { s1: { ppm_stats: "90-711", ppmStats: "90-711" } },
    placementGroups: [],
  };
  assert.deepEqual(groupsFor(ds, "MSPPM"), []);
  assert.deepEqual(requirementsOf(ds, "s1", "MSPPM"), { definite: ["90-707", "90-711", "90-777", "94-700"], groups: [] });
  // the same dataset with the group in its files: the stored pick settles it
  const withGroup = { ...ds, placementGroups: [{ ...STATS, id: "ppm_stats" }] };
  assert.deepEqual(groupState(withGroup, "s1", withGroup.placementGroups[0]), ["pick", "90-711"]);
  assert.deepEqual(requirementsOf(withGroup, "s1", "MSPPM"), { definite: ["94-700"], groups: [{ courses: STATS.courses, pick: "90-711" }] });
  // another program's group never applies, whatever its id says
  const other = { ...withGroup, placementGroups: [{ ...STATS, programs: ["MEIM"] }] };
  assert.deepEqual(groupsFor(other, "MSPPM"), []);
});

test("an EXEMPT exempts its own course once: no sibling expansion, no cross-program leak, freed units counted once", () => {
  const ds = {
    sections: [sec("90-707", 6), sec("90-711", 12), sec("90-777", 12), sec("94-700", 12)],
    students: [{ andrewId: "s1", program: "MSPPM" }, { andrewId: "s2", program: "MEIM" }],
    programs: [program("MSPPM", ["90-707", "90-711", "90-777", "94-700"]), program("MEIM", ["90-707", "94-700"])],
    exemptions: { s1: ["90-707"], s2: ["90-707"] },
    placements: { s1: { "course_90-707": "EXEMPT" }, s2: { "course_90-707": "EXEMPT" } },
    placementGroups: [STATS],
  };
  assert.deepEqual([...exemptCourses(ds, "s1")], ["90-707"]);
  assert.deepEqual(requirementsOf(ds, "s1", "MSPPM"), { definite: ["94-700"], groups: [] }, "the group is waived, its siblings are not exempt");
  assert.deepEqual(requirementsOf(ds, "s2", "MEIM"), { definite: ["94-700"], groups: [] }, "MEIM lists one member: no group, the one core is exempt");
  const units = Object.fromEntries(studentUnits(ds, []).map((r) => [r.andrewId, r.freed]));
  assert.deepEqual(units, { s1: 6, s2: 6 }, "the exempt course's units once, never its siblings'");
  assert.deepEqual(legacyGroupExemptions(ds), [], "a dataset converted since carries no expanded exemption");
  // a pick applied by the office never writes EXEMPT and never overrides an EXEMPT on file
  const picked = applyChoices(ds, [{ id: "MSPPM|90-707+90-711+90-777", program: "MSPPM", courses: STATS.courses, options: [], sources: [] }], [
    { itemId: "MSPPM|90-707+90-711+90-777", program: "MSPPM", courses: STATS.courses, pick: "90-711", decidedBy: "x", decidedAt: "", scope: "item", override: true },
  ]);
  assert.deepEqual(picked.placements.s1, { "course_90-707": "EXEMPT" });
});

test("a dataset converted before 2026-11-05 (one EXEMPT stored under the group id, every sibling exempt) still reads, and is flagged", () => {
  const ds = {
    sections: [sec("90-707", 6), sec("90-711", 12), sec("90-777", 12), sec("94-700", 12)],
    students: [{ andrewId: "s1", program: "MSPPM" }, { andrewId: "s2", program: "MSPPM" }],
    programs: [program("MSPPM", ["90-707", "90-711", "90-777", "94-700"])],
    exemptions: { s1: ["90-707", "90-711", "90-777"], s2: ["90-711"] },
    placements: { s1: { ppm_stats: "EXEMPT" }, s2: { ppm_stats: "90-711" } },
    placementGroups: [{ ...STATS, id: "ppm_stats", programs: ["MSPPM", "PPM", "MS", "MS3", "MS-DC"] }],
  };
  // the waiver is honoured as before
  assert.deepEqual(requirementsOf(ds, "s1", "MSPPM"), { definite: ["94-700"], groups: [] });
  // but the freed units count every sibling (30, not 6): the flag says so, once per student and group
  assert.equal(studentUnits(ds, []).find((r) => r.andrewId === "s1").freed, 30);
  assert.deepEqual(legacyGroupExemptions(ds), [{ andrewId: "s1", groupId: "ppm_stats", courses: ["90-707", "90-711", "90-777"] }]);
  assert.match(legacyExemptionsLine(legacyGroupExemptions(ds)), /^1 student carry an exemption an older convert expanded .* \(e\.g\. s1: 90-707, 90-711, 90-777 for one EXEMPT\)/);
  assert.equal(legacyExemptionsLine([]), "");
  // a pick is not an exemption; a group id the dataset no longer carries is not flagged either (nothing to compare to)
  assert.deepEqual(legacyGroupExemptions({ ...ds, placementGroups: [] }), []);
  // the camel-cased spelling an even older wire format gave the id is read too
  assert.deepEqual(legacyGroupExemptions({ ...ds, placements: { s1: { ppmStats: "EXEMPT" } }, placementGroups: [{ ...STATS, id: "ppmStats" }] }).map((r) => r.andrewId), ["s1"]);
});
