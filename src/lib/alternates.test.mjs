// node --test src/lib/alternates.test.mjs — 2026-11-05 (the owner's direction on the needs-attention UX): ONE set of
// suggested-swap words on both sides. alternates.ts (patternPhrase, alternatesFor, alternateWords, alternatesLine,
// fitsNote: the Review panel, the server's refusal, the problem rows) and scheduler/overrides.py (pattern_phrase,
// alternates_for, alternate_words, alternates_line, fits_note: the engine's refusal, the move preview, suggest_fix)
// must say the same thing on every case here; the Python half runs through the venv. Synthetic sections only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { alternateWords, alternatesFor, alternatesLine, describeTimes, engineClock, fitsNote, patternPhrase } = await import("./alternates.ts");

const python = existsSync(".venv/bin/python") ? ".venv/bin/python" : existsSync(".venv/Scripts/python.exe") ? ".venv/Scripts/python.exe" : "python";
const S = (course, section, mini, meetings, capacity = 0) => ({ course, section, title: "", units: 12, mini, meetings, capacity, enrolled: 0 });
const M = (days, start, end) => ({ days, start, end });
const AM = [570, 650]; // 9:30–10:50
const PM = [840, 920]; // 2:00–3:20

// 95-873: A3 (mini 1) and A4 (mini 2) at one clock time, C full at that clock, B full on TR afternoons
const A3 = S("95-873", "A3", "1", [M("MW", ...AM)], 20);
const A4 = S("95-873", "A4", "2", [M("MW", ...AM)], 20);
const B = S("95-873", "B", "F", [M("TR", ...PM)], 20);
const C = S("95-873", "C", "F", [M("MW", ...AM)], 20);
const X_A = S("90-711", "A", "2", [M("MW", ...AM)], 20); // a mini-2 clasher at that clock
const TBA = S("95-873", "T", "F", []);

/** [from, to, phrase]: the same list as tests/test_minis_and_alternates.py PHRASE_CASES. */
const PHRASES = [
  [A3, S("95-873", "A3b", "1", [M("MW", ...PM)]), "same days, different time"],
  [A3, S("95-873", "D", "1", [M("TR", ...AM)]), "MW → TR"],
  [A3, S("95-873", "D", "1", [M("TR", ...PM)]), "MW → TR, different time"],
  [A3, S("95-873", "D", "1", [M("R", ...AM)]), "once a week (R) instead of MW"],
  [S("95-873", "D", "1", [M("R", ...AM)]), A3, "MW instead of once a week (R)"],
  [A3, A4, "mini 2 instead of mini 1, same days and time"],
  [A4, A3, "mini 1 instead of mini 2, same days and time"],
  [A3, C, "the full semester instead of mini 1, same days and time"],
  [C, A4, "mini 2 instead of the full semester, same days and time"],
  [A3, B, "the full semester instead of mini 1, MW → TR, different time"],
  [S("95-873", "E", "F", [M("MW", ...AM), M("F", ...PM)]), S("95-873", "G", "F", [M("TR", ...AM), M("F", ...PM)]), "MW/F → TR/F"],
  [A3, S("95-873", "A3", "1", [M("MW", ...AM)]), "same days and time"],
  [null, A4, "MW 9:30AM-10:50AM, mini 2"],
  [null, B, "TR 2:00PM-3:20PM"],
  [A3, TBA, "no meeting time yet (TBA)"],
  [TBA, B, "TR 2:00PM-3:20PM"],
  // two rows at one time in two rooms are one time (distinctTimes / Section.times)
  [A3, S("95-873", "H", "1", [M("TR", ...AM), { ...M("TR", ...AM), room: "HBH 1002" }]), "MW → TR"],
];

test("patternPhrase says what the owner asked for on every case", () => {
  for (const [from, to, words] of PHRASES) assert.equal(patternPhrase(from, to), words, words);
  assert.equal(engineClock(570), "9:30AM");
  assert.equal(engineClock(0), "12:00AM");
  assert.equal(engineClock(750), "12:30PM");
  assert.equal(describeTimes(TBA), "TBA");
  assert.equal(describeTimes(S("x", "A", "F", [M("MW", ...AM), M("F", 540, 710)])), "MW 9:30AM-10:50AM; F 9:00AM-11:50AM");
});

const ds = { sections: [A3, A4, B, C, X_A] };
/** s0 holds A3 beside the mini-2 clasher; B is full (20 others in it). */
const rows = [["s0", "95-873", "95-873 A3", false], ["s0", "90-711", "90-711 A", false], ...Array.from({ length: 20 }, (_, i) => [`o${i}`, "95-873", "95-873 B", false])];

test("alternatesFor reads the week and the seat rule and puts the real choices first", () => {
  const alts = alternatesFor(ds, rows, "s0", "95-873");
  assert.deepEqual(alts.map((a) => [a.key, a.fits, a.seat]), [["95-873 B", true, false], ["95-873 A4", false, true], ["95-873 C", false, true]]);
  assert.deepEqual(alts[0], {
    key: "95-873 B", section: "B", from: "95-873 A3", times: "TR 2:00PM-3:20PM", mini: "F", fits: true, conflicts: [], seat: false, seats: "20 / 20",
    phrase: "the full semester instead of mini 1, MW → TR, different time",
  });
  assert.deepEqual(alts[1].conflicts, ["90-711 A"]);
  assert.equal(alternateWords(alts[0]), "A3 → B (the full semester instead of mini 1, MW → TR, different time; full, 20 / 20)");
  assert.equal(alternatesLine("95-873", alts), "Sections of 95-873 that fit this student's week: A3 → B (the full semester instead of mini 1, MW → TR, different time; full, 20 / 20).");
  assert.equal(fitsNote("95-873", alts), "Fits instead: B (the full semester instead of mini 1, MW → TR, different time; full)");
  assert.equal(alternatesLine("95-873", alts.slice(1)), "No other section of 95-873 fits this student's week; move one of the clashing courses instead.");
  assert.equal(fitsNote("95-873", alts.slice(1)), "No other section of 95-873 fits this week");
  // the seat the student holds is given back: a move between two full sections is not "full"
  const swapped = rows.map((r) => (r[0] === "s0" && r[1] === "95-873" ? [r[0], r[1], "95-873 B", false] : r[1] === "95-873" ? [r[0], r[1], "95-873 A3", false] : r));
  const back = Object.fromEntries(alternatesFor(ds, swapped, "s0", "95-873").map((a) => [a.key, a]));
  assert.equal(back["95-873 A3"].seat, false);
  assert.equal(back["95-873 A3"].seats, "20 / 20");
  // not in the course yet: no "from", each phrase is the section's own pattern
  const first = alternatesFor(ds, rows.filter((r) => !(r[0] === "s0" && r[1] === "95-873")), "s0", "95-873");
  assert.deepEqual(first.map((a) => a.key), ["95-873 A3", "95-873 B", "95-873 A4", "95-873 C"]);
  assert.equal(first[0].from, null);
  assert.equal(first[0].phrase, "MW 9:30AM-10:50AM, mini 1");
  assert.equal(alternateWords(first[0]), "A3 (MW 9:30AM-10:50AM, mini 1)");
  // more than three that fit: "and N more"
  const many = { sections: [A3, ...["D", "E", "G", "H"].map((l) => S("95-873", l, "1", [M("TR", ...PM)]))] };
  assert.match(alternatesLine("95-873", alternatesFor(many, [["s0", "95-873", "95-873 A3", false]], "s0", "95-873")), / and 1 more\.$/);
});

test("the engine (scheduler/overrides.py, through Python) says the same words on every case", () => {
  const code = `import json, sys
from scheduler.models import Dataset, Meeting, Program, Schedule, Section, Student
from scheduler.overrides import alternate_words, alternates_for, alternates_line, fits_note, pattern_phrase
body = json.load(sys.stdin)
def sec(s):
    return Section(s["course"], s["section"], "", 12, s["mini"], [Meeting(m["days"], m["start"], m["end"], m.get("room", "")) for m in s["meetings"]], s.get("capacity", 0))
phrases = [pattern_phrase(sec(a) if a else None, sec(b)) for a, b in body["phrases"]]
secs = [sec(s) for s in body["ds"]["sections"]]
students = {r[0] for r in body["rows"]}
ds = Dataset({s.key: s for s in secs}, {a: Student(a, "P") for a in students}, {"P": Program("P", ["95-873", "90-711"])}, {})
sch = Schedule({(r[0], r[1]): r[2] for r in body["rows"]})
alts = alternates_for(ds, sch, "s0", "95-873")
first = alternates_for(ds, Schedule({(r[0], r[1]): r[2] for r in body["rows"] if not (r[0] == "s0" and r[1] == "95-873")}), "s0", "95-873")
print(json.dumps({"phrases": phrases, "alts": alts, "words": [alternate_words(a) for a in alts], "line": alternates_line("95-873", alts),
                  "none": alternates_line("95-873", alts[1:]), "note": fits_note("95-873", alts), "note_none": fits_note("95-873", alts[1:]),
                  "first": first, "first_words": alternate_words(first[0])}))`;
  const input = JSON.stringify({ phrases: PHRASES.map(([a, b]) => [a, b]), ds, rows });
  const out = spawnSync(python, ["-c", code], { input, encoding: "utf8", env: { ...process.env, PYTHONUTF8: "1" } });
  assert.equal(out.status, 0, out.stderr);
  const py = JSON.parse(out.stdout);
  PHRASES.forEach(([, , words], i) => assert.equal(py.phrases[i], words, `engine pattern_phrase, case ${i}`));
  const alts = alternatesFor(ds, rows, "s0", "95-873");
  assert.deepEqual(py.alts, alts, "alternates_for / alternatesFor");
  assert.deepEqual(py.words, alts.map(alternateWords));
  assert.equal(py.line, alternatesLine("95-873", alts));
  assert.equal(py.none, alternatesLine("95-873", alts.slice(1)));
  assert.equal(py.note, fitsNote("95-873", alts));
  assert.equal(py.note_none, fitsNote("95-873", alts.slice(1)));
  const first = alternatesFor(ds, rows.filter((r) => !(r[0] === "s0" && r[1] === "95-873")), "s0", "95-873");
  assert.deepEqual(py.first, first);
  assert.equal(py.first_words, alternateWords(first[0]));
});

// 2026-11-20 (the build plan's section 7): a Z section is never an alternate, on both sides (overrides.alternates_for)
test("a Z section is never an alternate: alternatesFor and the engine's alternates_for leave it out", () => {
  const Z1 = S("95-873", "Z1", "F", [M("TR", ...PM)], 20);
  const zds = { sections: [A3, B, Z1, X_A] };
  const zrows = [["s0", "95-873", "95-873 A3", false], ["s0", "90-711", "90-711 A", false]];
  const alts = alternatesFor(zds, zrows, "s0", "95-873");
  assert.deepEqual(alts.map((a) => a.key), ["95-873 B"]);
  // only Z left: nothing to offer, and the line says so
  const only = alternatesFor({ sections: [A3, Z1] }, [["s0", "95-873", "95-873 A3", false]], "s0", "95-873");
  assert.deepEqual(only, []);
  assert.equal(fitsNote("95-873", only), "No other section of 95-873 fits this week");
  const code = `import json, sys
from scheduler.models import Dataset, Meeting, Program, Schedule, Section, Student
from scheduler.overrides import alternates_for
body = json.load(sys.stdin)
def sec(s):
    return Section(s["course"], s["section"], "", 12, s["mini"], [Meeting(m["days"], m["start"], m["end"]) for m in s["meetings"]], s.get("capacity", 0))
secs = [sec(s) for s in body["sections"]]
ds = Dataset({s.key: s for s in secs}, {"s0": Student("s0", "P")}, {"P": Program("P", ["95-873", "90-711"])}, {})
print(json.dumps(alternates_for(ds, Schedule({(r[0], r[1]): r[2] for r in body["rows"]}), "s0", "95-873")))`;
  const out = spawnSync(python, ["-c", code], { input: JSON.stringify({ sections: zds.sections, rows: zrows }), encoding: "utf8", env: { ...process.env, PYTHONUTF8: "1" } });
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout), alts);
});
