// node --test src/lib/section-kind.test.mjs — 2026-11-20 (the TBA question and Z sections): ONE rule for which sections
// a build may fill, on both sides. isZSection is the twin of models.is_z_letter / Section.z_section. section-kind.ts (buildMayFill, tbaLeftOut, rowsBuildMayNotAdd: the browser's check before it
// saves a build and the server's gate in createRun) and scheduler/models.py build_may_fill, engine.TBA_LEFT_OUT and
// webapi.rows_the_build_may_not_add (the engine's own check) must give the same answers on every case here. The
// Python half runs through the venv. Synthetic sections only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { TBA_LEFT_OUT, Z_ONLY, buildMayFill, isTbaLeftOut, isTbaSection, isZSection, rowsBuildMayNotAdd, tbaClassesInBuild, tbaLeftOut, unfillableMessage, zOnlyReason } =
  await import("./section-kind.ts");

const python = existsSync(".venv/bin/python") ? ".venv/bin/python" : existsSync(".venv/Scripts/python.exe") ? ".venv/Scripts/python.exe" : "python";
const S = (course, section, meetings) => ({ course, section, title: "", units: 12, mini: "F", meetings, capacity: 40, enrolled: 0 });
const M = (days, start, end) => ({ days, start, end });
const TIMED = S("90-777", "A", [M("MW", 570, 650)]);
const UNTIMED = S("93-861", "A", []);
const OTHER = S("95-119", "B", []);
const TIMED_Z = S("95-874", "Z1", [M("MW", 570, 650)]);
const UNTIMED_Z = S("95-796", "Z1", []);
const SECTIONS = [TIMED, UNTIMED, OTHER, TIMED_Z, UNTIMED_Z];
// the letters both sides must read alike: a Z section by letter only, after the trim and upper-casing
const Z_LETTERS = ["Z", "Z1", "Z2", "ZA", "ZB", "ZC", " z1 ", "z"];
const NOT_Z_LETTERS = ["A", "AZ", "W1", "L", "A1Z", ""];

// [name, assignments, kept rows ("aid|course|key"), placeTba]: what each side refuses
const GATES = [
  ["a kept locked row in a TBA class", [["s0", "93-861", "93-861 A", true]], ["s0|93-861|93-861 A"], false],
  ["a new row in a TBA class, answer no", [["s1", "93-861", "93-861 A", false]], [], false],
  ["a new row in a TBA class, answer yes", [["s1", "93-861", "93-861 A", false]], [], true],
  ["a new row in a timed class, answer no", [["s1", "90-777", "90-777 A", false]], [], false],
  ["a row of a student outside the build", [["o1", "95-119", "95-119 B", false]], ["o1|95-119|95-119 B"], false],
  ["a kept row and two new ones", [["s0", "93-861", "93-861 A", true], ["s2", "95-119", "95-119 B", false], ["s1", "93-861", "93-861 A", false]], ["s0|93-861|93-861 A"], false],
  // Z sections: refused whatever the TBA answer, unless kept
  ["a kept locked row in a Z section", [["s0", "95-874", "95-874 Z1", true]], ["s0|95-874|95-874 Z1"], true],
  ["a new row in a timed Z section, answer yes", [["s1", "95-874", "95-874 Z1", false]], [], true],
  ["a new row in an untimed Z section, answer no", [["s1", "95-796", "95-796 Z1", false]], [], false],
  ["a row of a student outside the build in a Z section", [["o1", "95-796", "95-796 Z1", false]], ["o1|95-796|95-796 Z1"], true],
];

test("the predicate: a section with no set time is filled only when the term said yes (or has not answered)", () => {
  assert.equal(isTbaSection(UNTIMED), true);
  assert.equal(isTbaSection(TIMED), false);
  assert.equal(isTbaSection({ meetings: undefined }), true);
  assert.equal(buildMayFill(TIMED), true);
  assert.equal(buildMayFill(UNTIMED), true);
  assert.equal(buildMayFill(TIMED, false), true);
  assert.equal(buildMayFill(UNTIMED, false), false);
  assert.equal(tbaLeftOut("93-861"), "93-861 has no set time this term, and this build does not place students in classes with no time");
  assert.equal(isTbaLeftOut(tbaLeftOut("93-861")), true);
  assert.equal(isTbaLeftOut("no seat: every section of 93-861 is full"), false);
});

test("Z sections: the letter alone decides, and a build never fills one whatever the TBA answer", () => {
  for (const letter of Z_LETTERS) assert.equal(isZSection({ section: letter }), true, letter);
  for (const letter of NOT_Z_LETTERS) assert.equal(isZSection({ section: letter }), false, letter);
  for (const placeTba of [true, false]) {
    assert.equal(buildMayFill(TIMED_Z, placeTba), false);
    assert.equal(buildMayFill(UNTIMED_Z, placeTba), false);
  }
  assert.equal(buildMayFill(TIMED_Z), false);
  assert.equal(buildMayFill(S("90-872", "W1", [M("MW", 570, 650)])), true, "a remote section with another letter is ordinary");
  assert.equal(zOnlyReason("95-898", ["Z1"]), "95-898 has only Z sections this term (Z1), and the scheduler does not place students in Z sections");
  assert.ok(zOnlyReason("95-898", ["Z1", "Z2"]).endsWith(Z_ONLY));
});

test("rowsBuildMayNotAdd refuses a new row in a Z section, and in a class with no set time when the term said no", () => {
  const got = GATES.map(([, rows, kept, placeTba]) => rowsBuildMayNotAdd(SECTIONS, rows, new Set(kept), placeTba).map((r) => `${r.andrewId} in ${r.key}`));
  assert.deepEqual(got, [[], ["s1 in 93-861 A"], [], [], [], ["s1 in 93-861 A", "s2 in 95-119 B"], [], ["s1 in 95-874 Z1"], ["s1 in 95-796 Z1"], []]);
  assert.deepEqual(
    rowsBuildMayNotAdd(SECTIONS, [["s1", "95-874", "95-874 Z1", false], ["s2", "93-861", "93-861 A", false]], new Set(), false).map((r) => r.why),
    ["z", "tba"],
  );
  assert.equal(
    unfillableMessage({ andrewId: "s1", key: "95-796 Z1", why: "z" }),
    "This build placed a student in a class it does not use: 95-796 Z1 (a Z section). The scheduler never does that, so the page sent something the build did not make. Build again.",
  );
  assert.equal(
    unfillableMessage({ andrewId: "s1", key: "93-861 A", why: "tba" }),
    "This build placed a student in a class it does not use: 93-861 A (no set time, and this build does not place students in classes with no time). The scheduler never does that, so the page sent something the build did not make. Build again.",
  );
});

test("the engine gives the same answers (models.build_may_fill, engine.TBA_LEFT_OUT, webapi.rows_the_build_may_not_add)", () => {
  const code = String.raw`
import json, sys
from scheduler.engine import TBA_LEFT_OUT
from scheduler.models import Z_ONLY, Dataset, Meeting, Program, Schedule, Section, Student, build_may_fill, is_z_letter, z_only_reason
from scheduler.webapi import rows_the_build_may_not_add
cases = json.load(sys.stdin)
secs = {}
for s in cases["sections"]:
    secs[s["course"] + " " + s["section"]] = Section(s["course"], s["section"], "", 12, "F",
        [Meeting(m["days"], m["start"], m["end"]) for m in s["meetings"]], 40, 0)
students = {a: Student(a, "OUT" if a.startswith("o") else "IN") for a in ("s0", "s1", "s2", "o1")}
ds = Dataset(sections=secs, students=students, programs={"IN": Program("IN", []), "OUT": Program("OUT", [])}, exemptions={})
pred = [[build_may_fill(secs[k]), build_may_fill(secs[k], True), build_may_fill(secs[k], False)] for k in ("90-777 A", "93-861 A", "95-874 Z1", "95-796 Z1")]
letters = [is_z_letter(x) for x in cases["letters"]]
zsec = [secs[k].z_section for k in secs]
gates = []
for _name, rows, kept, place_tba in cases["gates"]:
    base = Schedule()
    for row in kept:
        a, c, k = row.split("|")
        base.assignments[(a, c)] = k
        if not a.startswith("o"):
            base.locked.add((a, c))
    sch = Schedule(assignments={(a, c): k for a, c, k, _l in rows}, locked={(a, c) for a, c, _k, l in rows if l})
    gates.append(sorted(rows_the_build_may_not_add(ds, sch, base, {"IN"}, place_tba)))
print(json.dumps({"left_out": TBA_LEFT_OUT, "z_only": Z_ONLY, "z_reason": z_only_reason("95-898", ["Z1", "Z2"]), "pred": pred,
                  "letters": letters, "zsec": zsec, "gates": gates}))
`;
  const input = JSON.stringify({ sections: SECTIONS, gates: GATES, letters: [...Z_LETTERS, ...NOT_Z_LETTERS] });
  const out = spawnSync(python, ["-c", code], { input, encoding: "utf8", env: { ...process.env, PYTHONUTF8: "1" } });
  assert.equal(out.status, 0, out.stderr);
  const py = JSON.parse(out.stdout);
  assert.equal(py.left_out, TBA_LEFT_OUT);
  assert.deepEqual(py.pred, [TIMED, UNTIMED, TIMED_Z, UNTIMED_Z].map((s) => [buildMayFill(s), buildMayFill(s, true), buildMayFill(s, false)]));
  assert.deepEqual(py.letters, [...Z_LETTERS, ...NOT_Z_LETTERS].map((section) => isZSection({ section })));
  assert.deepEqual(py.zsec, SECTIONS.map(isZSection));
  assert.equal(py.z_only, Z_ONLY);
  assert.equal(py.z_reason, zOnlyReason("95-898", ["Z1", "Z2"]));
  const ts = GATES.map(([, rows, kept, placeTba]) => rowsBuildMayNotAdd(SECTIONS, rows, new Set(kept), placeTba).map((r) => `${r.andrewId} in ${r.key}`).sort());
  assert.deepEqual(py.gates, ts);
});

test("tbaClassesInBuild asks only for a class with no set time an in-scope student still needs", () => {
  // a plain TBA core: a student of a program whose core has an untimed section is asked about that section; a Z section
  // with no set time is never asked, and a course's timed section is not a TBA class
  const plain = {
    sections: [TIMED, UNTIMED, S("94-125", "A", []), S("94-125", "B", [M("TR", 570, 650)]), S("93-861", "Z1", [])],
    programs: [
      { name: "MS-DA", coreCourses: ["90-777", "93-861"] },
      { name: "MSPPM", coreCourses: ["94-125"] },
    ],
    students: [{ andrewId: "a1", program: "MS-DA" }, { andrewId: "a2", program: "MSPPM" }],
    exemptions: {},
  };
  assert.deepEqual(tbaClassesInBuild(plain, ["MS-DA"]), ["93-861 A"], "a Z section with no set time is never asked about");
  assert.deepEqual(tbaClassesInBuild(plain, ["MSPPM"]), ["94-125 A"]);
  assert.deepEqual(tbaClassesInBuild(plain, []), ["93-861 A", "94-125 A"]);
  assert.deepEqual(tbaClassesInBuild({ ...plain, students: [] }, []), [], "no student needs anything, so nothing is asked");
  // a program whose only in-scope student is EXEMPT from its one TBA core raises nothing (the part-2 bug, now fixed)
  assert.deepEqual(tbaClassesInBuild({ ...plain, exemptions: { a2: ["94-125"] } }, ["MSPPM"]), []);

  // an either-or group whose timed and untimed alternatives the program lists: the untimed alternative is asked only
  // when a student needs it. fill by seats may fill every alternative; a concrete pick of the untimed one needs it; a
  // pick of the timed one drops the untimed; an exemption from the group asks nothing
  const group = {
    sections: [S("95-700", "A", [M("MW", 570, 650)]), S("95-701", "A", [])],
    programs: [{ name: "MISM", coreCourses: ["95-700", "95-701"] }],
    placementGroups: [{ id: "g", courses: ["95-700", "95-701"], programs: ["MISM"] }],
    students: [{ andrewId: "s", program: "MISM" }],
    exemptions: {},
  };
  const withPick = (pick) => ({ ...group, placements: { s: { g: pick } } });
  assert.deepEqual(tbaClassesInBuild(withPick("ANY"), ["MISM"]), ["95-701 A"], "fill by seats asks the untimed alternative");
  assert.deepEqual(tbaClassesInBuild(withPick("95-701"), ["MISM"]), ["95-701 A"], "a concrete pick of the untimed alternative is asked");
  assert.deepEqual(tbaClassesInBuild(withPick("95-700"), ["MISM"]), [], "a pick of the timed alternative drops the untimed one");
  assert.deepEqual(tbaClassesInBuild({ ...withPick("ANY"), exemptions: { s: ["95-700"] } }, ["MISM"]), [], "exempt from the group asks nothing");

  // review: a Master cell naming another course in place of its column's (a replacement course) is a class the build
  // places students in, so its untimed section is asked about; EXEMPT and the column's own course are not
  const replaced = {
    sections: [TIMED, S("90-712", "A", [])],
    programs: [{ name: "MS-DA", coreCourses: ["90-777"] }, { name: "MSPPM", coreCourses: [] }],
    students: [{ andrewId: "x1", program: "MS-DA" }, { andrewId: "x2", program: "MSPPM" }],
    exemptions: {},
    placements: { x1: { "course_90-777": "90-712" }, x2: { "course_90-777": "EXEMPT" } },
  };
  assert.deepEqual(tbaClassesInBuild(replaced, ["MS-DA"]), ["90-712 A"]);
  assert.deepEqual(tbaClassesInBuild(replaced, ["MSPPM"]), [], "a student outside the build's programs is not asked about");
  assert.deepEqual(tbaClassesInBuild({ ...replaced, placements: { x1: { "course_90-777": "EXEMPT" } } }, ["MS-DA"]), []);
  assert.deepEqual(tbaClassesInBuild({ ...replaced, placements: { x1: { "course_90-777": "90-777" } } }, ["MS-DA"]), []);
});

test("tbaClassesInBuild surfaces an undecided cell's default-first course and a first-only remaining member", () => {
  // 2026-11-20 (the owner): with no office pick a non-exempt student takes the FIRST course of the cell. When that
  // default-first course has only a section with no set time, the build must ask about it (part-2 bug: the undecided
  // group was invisible to the TBA scan, so the question was skipped and TBA placement silently enabled)
  const undecided = {
    sections: [S("90-711", "A", []), S("90-707", "A", [M("MW", 570, 650)]), S("90-777", "A", [M("TR", 570, 650)])],
    programs: [{ name: "MSPPM", coreCourses: ["90-711", "90-707", "90-777"] }],
    placementGroups: [{ id: "stats", courses: ["90-711", "90-707", "90-777"], programs: ["MSPPM"] }],
    students: [{ andrewId: "s", program: "MSPPM" }],
    exemptions: {},
  };
  assert.deepEqual(tbaClassesInBuild(undecided, ["MSPPM"]), ["90-711 A"], "the undecided cell's TBA default-first is asked");
  const firstTimed = { ...undecided, sections: [S("90-711", "A", [M("MW", 570, 650)]), S("90-707", "A", []), S("90-777", "A", [M("TR", 570, 650)])] };
  assert.deepEqual(tbaClassesInBuild(firstTimed, ["MSPPM"]), [], "a timed default-first drops the later TBA members");

  // first-only exempt: the student moves UP to a remaining member; a remaining member with no set time is asked about.
  // exempt from the first course 90-707 (timed), remaining = 90-711 (TBA) and 90-777 (timed)
  const remaining = {
    sections: [S("90-707", "A", [M("MW", 570, 650)]), S("90-711", "A", []), S("90-777", "A", [M("TR", 570, 650)])],
    programs: [{ name: "MSPPM", coreCourses: ["90-707", "90-711", "90-777"] }],
    placementGroups: [{ id: "stats", courses: ["90-707", "90-711", "90-777"], programs: ["MSPPM"] }],
    students: [{ andrewId: "s", program: "MSPPM" }],
    exemptions: { s: ["90-707"] },
    exemptRules: { "MSPPM|90-707;90-711;90-777": "first_only" }, // the saved answer for this cell's exact courses
  };
  assert.deepEqual(tbaClassesInBuild(remaining, ["MSPPM"]), ["90-711 A"], "a first-only remaining member with no set time is asked");
  // the same exemption under the whole-requirement rule waives the cell: the only student needs no stats, nothing asked
  assert.deepEqual(tbaClassesInBuild({ ...remaining, exemptRules: { "MSPPM|90-707;90-711;90-777": "whole" } }, ["MSPPM"]), []);
  // an answer saved for the cell before the map changed it (no 90-777 then) does not apply: the whole rule, nothing asked
  assert.deepEqual(tbaClassesInBuild({ ...remaining, exemptRules: { "MSPPM|90-707;90-711": "first_only" } }, ["MSPPM"]), []);
});
