// node --test src/lib/exempt-rule.test.mjs: the saved exempt answer for multi-course either-or cells (2026-11-20, the
// owner), one per program AND cell, keyed by the cell's exact course list. The engine side (groupState / fill_options
// under the answer, the key format, which cells ask) is the shared-vector test (either-or-parity.test.mjs); this is the
// UI-and-storage side.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const {
  EXEMPT_FIRST_ONLY,
  EXEMPT_WHOLE,
  allOf,
  cellCourses,
  cellName,
  cellsNeedingExemptRule,
  cleanExemptRules,
  exemptCountsLine,
  exemptRuleFirstOnlyLine,
  exemptRuleKey,
  exemptRulePolicyLegend,
  exemptRulePolicyWords,
  earlierExemptAnswer,
  earlierExemptLine,
  exemptRuleQuestionLine,
  exemptRulesForBuild,
  exemptRulesOf,
  isExemptRule,
  multiCourseCells,
  orList,
  savedExemptRule,
  withExemptRules,
} = await import("./exempt-rule.ts");

const STATS = { id: "stats", courses: ["90-707", "90-711", "90-777"], programs: ["MSPPM"] };
const ECON = { id: "econ", courses: ["90-710", "90-709"], programs: ["MSPPM"] };
const K_STATS = "MSPPM|90-707;90-711;90-777";
const K_ECON = "MSPPM|90-710;90-709";
const ds = (over = {}) => ({
  programs: [{ name: "MSPPM", coreCourses: ["90-707", "90-711", "90-777", "90-710", "90-709", "94-700"] }],
  students: [{ andrewId: "s1", program: "MSPPM" }],
  exemptions: {},
  placements: {},
  placementGroups: [STATS, ECON],
  ...over,
});
const exemptFrom707 = () => ds({ exemptions: { s1: ["90-707"] }, placements: { s1: { "course_90-707": "EXEMPT" } } });

test("the key is the program and the cell's exact course list", () => {
  assert.equal(exemptRuleKey("MSPPM", STATS.courses), K_STATS);
  assert.equal(exemptRuleKey("MSPPM", ECON.courses), K_ECON);
});

test("exemptRulesOf / cleanExemptRules keep only per-cell keys with one of the two known words", () => {
  assert.deepEqual(
    exemptRulesOf({ exemptRules: { [K_STATS]: "first_only", "MSISPM|90-707;90-711;90-777": "whole", "MAM|90-710;90-709": "nonsense", "MEIM|90-710;90-709": 3 } }),
    { [K_STATS]: "first_only", "MSISPM|90-707;90-711;90-777": "whole" },
  );
  // a bare program (the answers were keyed by program before the per-cell rule) and a one-course key are not kept
  assert.deepEqual(exemptRulesOf({ exemptRules: { MSPPM: "first_only", "MSPPM|90-707": "whole" } }), {});
  assert.deepEqual(exemptRulesOf(null), {});
  assert.deepEqual(exemptRulesOf({}), {});
  assert.deepEqual(cleanExemptRules({ [K_STATS]: "whole", [K_ECON]: "", "A|1;2": "first_only" }), { [K_STATS]: "whole", "A|1;2": "first_only" });
  assert.ok(isExemptRule("whole") && isExemptRule("first_only") && !isExemptRule("x"));
});

test("savedExemptRule reads one cell by its exact course list; a changed or missing cell has none", () => {
  const saved = { [K_STATS]: "first_only" };
  assert.equal(savedExemptRule(saved, "MSPPM", STATS.courses), "first_only");
  assert.equal(savedExemptRule(saved, "MSPPM", ECON.courses), undefined, "another cell of the same program");
  assert.equal(savedExemptRule(saved, "MSPPM", ["90-707", "90-711"]), undefined, "the cell before 90-777 was added");
  assert.equal(savedExemptRule(saved, "MSISPM", STATS.courses), undefined, "another program's cell with the same courses");
});

test("withExemptRules writes the answers on the dataset, the SAME object when there are none", () => {
  const d = ds();
  assert.equal(withExemptRules(d, {}), d);
  assert.equal(withExemptRules(d, undefined), d);
  assert.equal(withExemptRules(d, { MAM: "first_only" }), d, "no valid key: unchanged");
  const out = withExemptRules(d, { [K_STATS]: "first_only" });
  assert.notEqual(out, d);
  assert.deepEqual(out.exemptRules, { [K_STATS]: "first_only" });
});

test("multiCourseCells lists every (program, cell) with 2+ courses and its facts (for the Build page Policies)", () => {
  const rows = multiCourseCells(ds());
  assert.deepEqual(rows.map((r) => [r.key, r.program, r.courses, r.named]), [
    [K_STATS, "MSPPM", STATS.courses, []],
    [K_ECON, "MSPPM", ECON.courses, []],
  ]);
  // facts: who is exempt from which course of each cell
  assert.deepEqual(multiCourseCells(exemptFrom707())[0].named, [{ course: "90-707", count: 1 }]);
  // scope narrows it
  assert.deepEqual(multiCourseCells(ds(), ["OTHER"]), []);
});

test("cellsNeedingExemptRule: only a cell with a student exempt from one of its courses, a remaining course, and no saved answer for its key", () => {
  // no exempt student: nothing to ask
  assert.deepEqual(cellsNeedingExemptRule(ds(), [], {}), []);
  // s1 exempt from 90-707 (a stats member), no saved answer: the stats cell needs an answer; econ does not
  const need = cellsNeedingExemptRule(exemptFrom707(), [], {});
  assert.deepEqual(need.map((c) => [c.key, c.program, c.courses, c.named]), [[K_STATS, "MSPPM", STATS.courses, [{ course: "90-707", count: 1 }]]]);
  // answered already for this exact cell: never asked again
  assert.deepEqual(cellsNeedingExemptRule(exemptFrom707(), [], { [K_STATS]: "whole" }), []);
  // a saved answer for another cell of the same program, or for the cell as it was before the map changed it, does not count
  assert.equal(cellsNeedingExemptRule(exemptFrom707(), [], { [K_ECON]: "whole" }).length, 1);
  assert.equal(cellsNeedingExemptRule(exemptFrom707(), [], { "MSPPM|90-707;90-711": "whole" }).length, 1);
  // exempt from EVERY member: no remaining course, so the answer cannot change the outcome: not asked
  const all = ds({ exemptions: { s1: ["90-707", "90-711", "90-777"] }, placements: { s1: { "course_90-707": "EXEMPT", "course_90-711": "EXEMPT", "course_90-777": "EXEMPT" } } });
  assert.deepEqual(cellsNeedingExemptRule(all, [], {}), []);
  // a member pick (exam placement) settles the group, so an exemption on another member is not asked about
  const picked = ds({ exemptions: { s1: ["90-707"] }, placements: { s1: { "course_90-707": "EXEMPT", "course_90-711": "90-711" } } });
  assert.deepEqual(cellsNeedingExemptRule(picked, [], {}), []);
  // out of scope: not asked
  assert.deepEqual(cellsNeedingExemptRule(exemptFrom707(), ["OTHER"], {}), []);
});

test("two cells of one program are two questions, each naming the course its exemptions name", () => {
  const both = ds({
    students: [{ andrewId: "s1", program: "MSPPM" }, { andrewId: "s2", program: "MSPPM" }],
    exemptions: { s1: ["90-707"], s2: ["90-710"] },
    placements: { s1: { "course_90-707": "EXEMPT" }, s2: { "course_90-710": "EXEMPT" } },
  });
  const need = cellsNeedingExemptRule(both, [], {});
  assert.deepEqual(need.map((c) => c.key), [K_STATS, K_ECON]);
  assert.equal(
    exemptRuleQuestionLine(need[0]),
    "MSPPM students marked exempt from 90-707 in the requirement (90-707; 90-711; 90-777): exempt from all three, or just 90-707?",
  );
  assert.equal(exemptRuleQuestionLine(need[1]), "MSPPM students marked exempt from 90-710 in the requirement (90-710; 90-709): exempt from both, or just 90-710?");
});

test("exemptRulesForBuild: nothing pending returns the saved answers, nothing asked", async () => {
  let asked = 0;
  const saved = { [K_STATS]: "whole" };
  const out = await exemptRulesForBuild({
    term: { id: "t1", exemptRules: saved },
    dataset: exemptFrom707(),
    programs: [],
    ask: async () => (asked++, {}),
    save: async () => assert.fail("nothing to save"),
  });
  assert.deepEqual(out, saved);
  assert.equal(asked, 0, "an answered cell is never asked");
});

test("exemptRulesForBuild: a build that cannot ask uses the whole-requirement fallback and saves nothing", async () => {
  let saved = 0;
  const out = await exemptRulesForBuild({
    term: { id: "t1", exemptRules: {} },
    dataset: exemptFrom707(),
    programs: [],
    save: async () => saved++,
  });
  assert.deepEqual(out, {});
  assert.equal(saved, 0);
});

test("exemptRulesForBuild: the question is asked once, the answer saved by cell key then merged over the saved ones", async () => {
  const savedCalls = [];
  const out = await exemptRulesForBuild({
    term: { id: "t1", exemptRules: { "MSISPM|90-707;90-711;90-777": "whole" } },
    dataset: exemptFrom707(),
    programs: [],
    ask: async (q) => {
      assert.equal(q.termId, "t1");
      assert.equal(q.usePreferences, false, "the term's preferences setting is off: the words promise no preference");
      assert.deepEqual(q.cells.map((c) => c.key), [K_STATS]);
      return { [K_STATS]: "first_only", [K_ECON]: "whole" }; // an answer for a cell not asked is not saved
    },
    save: async (a) => savedCalls.push(a),
  });
  assert.deepEqual(savedCalls, [{ [K_STATS]: "first_only" }]);
  assert.deepEqual(out, { "MSISPM|90-707;90-711;90-777": "whole", [K_STATS]: "first_only" });
});

test("exemptRulesForBuild: a cell the map changed is asked again; the old key stays as it was", async () => {
  const savedCalls = [];
  const out = await exemptRulesForBuild({
    term: { id: "t1", exemptRules: { "MSPPM|90-707;90-711": "first_only" } },
    dataset: exemptFrom707(),
    programs: [],
    ask: async (q) => {
      assert.deepEqual(q.cells.map((c) => c.key), [K_STATS], "the stats cell now lists 90-777 too: asked again");
      // review: the question names the answer saved for the old course list, so Erin sees why it is asked again
      assert.deepEqual(q.cells[0].earlier, { courses: ["90-707", "90-711"], rule: "first_only" });
      assert.equal(
        earlierExemptLine(q.cells[0].earlier, q.cells[0].courses),
        'You answered "Just the named course" for (90-707; 90-711). The Curriculum map now lists (90-707; 90-711; 90-777), so that answer no longer applies.',
      );
      return { [K_STATS]: "whole" };
    },
    save: async (a) => savedCalls.push(a),
  });
  assert.deepEqual(savedCalls, [{ [K_STATS]: "whole" }]);
  assert.deepEqual(out, { "MSPPM|90-707;90-711": "first_only", [K_STATS]: "whole" });
});

test("review: an earlier answer is named only for a changed cell of the same program, never for an answered or current cell", () => {
  const cells = [
    { key: K_STATS, program: "MSPPM", courses: STATS.courses, named: [] },
    { key: "MSPPM|90-710;90-709", program: "MSPPM", courses: ["90-710", "90-709"], named: [] },
  ];
  const saved = {
    "MSPPM|90-707;90-711": "whole", // the stats cell before the map added 90-777
    "MSISPM|90-707;90-777": "first_only", // another program's
    "MSPPM|90-710;90-709": "first_only", // a cell in the map now: never an "earlier" answer of another cell
  };
  assert.deepEqual(earlierExemptAnswer(saved, cells[0], cells), { courses: ["90-707", "90-711"], rule: "whole" });
  assert.equal(earlierExemptAnswer(saved, cells[1], cells), null, "answered: nothing earlier to name");
  assert.equal(earlierExemptAnswer({ ...saved, [K_STATS]: "whole" }, cells[0], cells), null);
  assert.equal(earlierExemptAnswer({ "MSISPM|90-707;90-777": "first_only" }, cells[0], cells), null);
  const words = exemptRulePolicyWords(undefined, { ...cells[0], earlier: { courses: ["90-707", "90-711"], rule: "whole" } }).join(" ");
  assert.match(words, /Not answered yet\..*You answered "All of them" for \(90-707; 90-711\)\. The Curriculum map now lists \(90-707; 90-711; 90-777\), so that answer no longer applies\./);
});

test("review: exemptRulesForBuild tells the dialog the term's preferences setting", async () => {
  let seen;
  await exemptRulesForBuild({
    term: { id: "t1", exemptRules: {}, settingsDefaults: { usePreferences: true } },
    dataset: exemptFrom707(),
    programs: [],
    ask: async (q) => ((seen = q.usePreferences), { [K_STATS]: "first_only" }),
    save: async () => {},
  });
  assert.equal(seen, true);
});

test("exemptRulesForBuild: Back (null) gives 'back' and saves nothing", async () => {
  let saved = 0;
  const out = await exemptRulesForBuild({
    term: { id: "t1", exemptRules: {} },
    dataset: exemptFrom707(),
    programs: [],
    ask: async () => null,
    save: async () => saved++,
  });
  assert.equal(out, "back");
  assert.equal(saved, 0);
});

test("the question's words name the real courses, and each course when students are exempt from different ones", () => {
  assert.equal(cellCourses(["90-707", "90-711", "90-777"]), "90-707; 90-711; 90-777");
  assert.equal(cellName(["90-707", "90-711", "90-777"], "Statistics"), "Statistics (90-707; 90-711; 90-777)");
  assert.equal(cellName(["90-707", "90-711"]), "the requirement (90-707; 90-711)");
  assert.deepEqual([2, 3, 4, 9].map(allOf), ["both", "all three", "all four", "all 9"]);
  assert.equal(orList(["90-707", "90-711", "90-777"]), "90-707, 90-711 or 90-777");
  const one = { program: "MSISPM", courses: STATS.courses, named: [{ course: "90-707", count: 4 }] };
  assert.equal(
    exemptRuleQuestionLine(one, "Statistics"),
    "MSISPM students marked exempt from 90-707 in Statistics (90-707; 90-711; 90-777): exempt from all three, or just 90-707?",
  );
  const two = { ...one, named: [{ course: "90-707", count: 4 }, { course: "90-777", count: 1 }] };
  assert.equal(
    exemptRuleQuestionLine(two),
    "MSISPM students marked exempt from 90-707 or 90-777 in the requirement (90-707; 90-711; 90-777): exempt from all three, or just the course each is marked exempt from?",
  );
  assert.equal(exemptCountsLine(two.named), "4 students exempt from 90-707. 1 student exempt from 90-777.");
  assert.match(exemptRuleFirstOnlyLine(one), /one of the others \(90-711 or 90-777\)/);
  assert.match(exemptRuleFirstOnlyLine(two), /one of the other courses they are not exempt from/);
});

test("review: one course left reads 'Moved to 90-709.', and a preference is promised only while the setting is on", () => {
  const econ = { program: "MSPPM", courses: ["90-710", "90-709"], named: [{ course: "90-710", count: 3 }] };
  assert.equal(exemptRuleFirstOnlyLine(econ), "Moved to 90-709.");
  assert.equal(exemptRuleFirstOnlyLine(econ, true), "Moved to 90-709.");
  const stats = { program: "MSPPM", courses: STATS.courses, named: [{ course: "90-707", count: 2 }] };
  assert.equal(exemptRuleFirstOnlyLine(stats), "Moved to one of the others (90-711 or 90-777). The build spreads them evenly.");
  assert.equal(
    exemptRuleFirstOnlyLine(stats, true),
    "Moved to one of the others (90-711 or 90-777). The build uses a student's preferred course first, then spreads the rest evenly.",
  );
  assert.doesNotMatch(exemptRulePolicyWords(EXEMPT_FIRST_ONLY, stats).join(" "), /prefer|honour/);
  assert.match(exemptRulePolicyWords(EXEMPT_FIRST_ONLY, stats, false, true).join(" "), /preferred course first/);
  assert.match(exemptRulePolicyWords(EXEMPT_FIRST_ONLY, econ).join(" "), /Just the named course: .*Moved to 90-709\./);
});

test("the Policies words name the cell, the unanswered state, both answers and the facts", () => {
  const cell = { program: "MSPPM", courses: STATS.courses, named: [{ course: "90-707", count: 2 }] };
  assert.equal(exemptRulePolicyLegend(cell), "MSPPM · the requirement (90-707; 90-711; 90-777)");
  assert.match(exemptRulePolicyWords(undefined, cell).join(" "), /Not answered yet.*The next build asks/);
  assert.match(exemptRulePolicyWords(undefined, { ...cell, named: [] }).join(" "), /No student is marked exempt here/);
  assert.match(exemptRulePolicyWords(EXEMPT_WHOLE, cell).join(" "), /All of them: .*none of the courses/);
  assert.match(exemptRulePolicyWords(EXEMPT_FIRST_ONLY, cell).join(" "), /Just the named course: .*takes another course of it\. Moved to one of the others \(90-711 or 90-777\)\. The build spreads them evenly\./);
  assert.match(exemptRulePolicyWords(EXEMPT_WHOLE, cell).join(" "), /2 students exempt from 90-707\./);
  assert.ok(exemptRulePolicyWords(EXEMPT_WHOLE, cell, true).some((l) => /closed/.test(l)));
});
