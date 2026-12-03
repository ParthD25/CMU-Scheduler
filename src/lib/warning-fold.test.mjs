// node --test src/lib/warning-fold.test.mjs — which warning lines Upload and Results fold (the owner, 2026-11-20:
// Erin does not need notes about classes no program uses). The lines are Set B's own (tests/fixtures/setb_f26), as the
// converter writes them; `use` is Set B's 42 program classes (tests/test_live_setb.py pins the same 42).
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { foldGroup, foldNotes, foldSummary, isFolded, parseAbout, INVENTORY_KINDS } = await import("./warning-fold.ts");

const USE = new Set(["10-601", "90-707", "90-709", "90-710", "90-711", "90-713", "90-714", "90-727", "90-741", "90-777", "90-800",
  "90-812", "90-819", "90-836", "91-801", "93-703", "93-840", "93-847", "93-861", "93-877", "94-700", "94-804", "94-834", "94-879",
  "95-703", "95-710", "95-740", "95-752", "95-762", "95-796", "95-813", "95-815", "95-819", "95-843", "95-866", "95-871", "95-877",
  "95-886", "95-888", "95-891", "95-895", "95-896"]);

const line = (message, about) => ({ message, ...(about ? { about } : {}) });
// folded: about a class no program uses
const TBA_90700 = line("master courses row 8: 90-700 A is TBA; kept with no meeting time (placeable; never a time conflict; listed as TBA)", { kind: "tba", section: "90-700 A" });
const UNITS_90898 = line("master courses row 71: 90-898 A has -1 units (variable); stored as 0", { kind: "units", section: "90-898 A" });
const ROOM_BH = line("Room 'BH A53' is not in the room capacity sheet (seats unknown unless typed on the courses tab)", { kind: "room_unknown", room: "BH A53", sections: ["90-825 A"] });
// shown: about a program class
const TBA_93861 = line("master courses row 113: 93-861 A is TBA; kept with no meeting time (placeable; never a time conflict; listed as TBA)", { kind: "tba", section: "93-861 A" });
const NONE_90727 = line("master courses row 33: 90-727 A has no meeting time; skipped (not invented)", { kind: "no_meeting", section: "90-727 A" });
const ROOM_DNM = line("Room 'DNM DNM' is not in the room capacity sheet (seats unknown unless typed on the courses tab)", {
  kind: "room_unknown",
  room: "DNM DNM",
  sections: ["90-700 A", "90-898 A", "90-925 A", "93-861 A"],
});
// always shown: never marked
const ALWAYS = [
  line("90711 exemptions row 5: test0042 already has EXEMPT for course_90-711; kept first"),
  line("95-710 Preferences row 7: test0101 named 95-710 B; the build does not read preferences yet"),
  line("Conflict Sheets: this looks like the Master sheet, not the Conflict Sheets (tabs: courses). Is this the right workbook for this slot?"),
  line("test0007: 90711 exemptions row 4 and Students row 9 disagree about 90-711. Upload asks which is right; the build uses neither until you choose."),
  line("HBH A301 · 90-710 A + 90-710 B + 94-804 B1: 163 / 150. The office's own placements were kept past the room's seats (13 over)."),
  // an old report's TBA line: no `about`, so it shows
  line("master courses row 8: 90-700 A is TBA; kept with no meeting time (placeable; never a time conflict; listed as TBA)"),
];

test("only a marked line about a class no program uses folds", () => {
  for (const l of [TBA_90700, UNITS_90898, ROOM_BH]) assert.equal(isFolded(l.about, USE), true, l.message);
  for (const l of [TBA_93861, NONE_90727, ROOM_DNM, ...ALWAYS]) assert.equal(isFolded(l.about, USE), false, l.message);
});

test("nothing folds before the classes the programs use are known", () => {
  for (const l of [TBA_90700, UNITS_90898, ROOM_BH]) assert.equal(isFolded(l.about, null), false);
});

test("a room not on the sheet folds only when it names sections and none is a program class", () => {
  assert.equal(isFolded({ kind: "room_unknown", room: "X 1" }, USE), false);
  assert.equal(isFolded({ kind: "room_unknown", room: "X 1", sections: [] }, USE), false);
  assert.equal(isFolded({ kind: "units" }, USE), false, "a mark with no section never folds");
  assert.equal(isFolded({ kind: "student", section: "90-700 A" }, USE), false, "an unknown kind never folds");
});

test("foldNotes keeps every line, in order, shown or folded", () => {
  const all = [TBA_90700, ...ALWAYS.slice(0, 2), TBA_93861, UNITS_90898, NONE_90727, ROOM_BH, ROOM_DNM, ...ALWAYS.slice(2)];
  const { shown, folded } = foldNotes(all, USE);
  assert.deepEqual(folded, [TBA_90700, UNITS_90898, ROOM_BH]);
  assert.deepEqual(shown, [...ALWAYS.slice(0, 2), TBA_93861, NONE_90727, ROOM_DNM, ...ALWAYS.slice(2)]);
  assert.equal(shown.length + folded.length, all.length);
  assert.deepEqual(foldNotes(all, null), { shown: all, folded: [] });
});

test("the closed line says how many", () => {
  assert.equal(foldSummary(1), "1 more note is about classes no program uses");
  assert.equal(foldSummary(1223), "1,223 more notes are about classes no program uses");
});

test("a convert group: as it is, hidden when every line folds, or about the lines left", () => {
  const tba = { type: "tba", count: 3, message: "3 offering(s) are TBA on the sheets", examples: [TBA_90700.message, TBA_93861.message, "x"], marks: [TBA_90700.about, TBA_93861.about, { kind: "tba", section: "90-898 A" }] };
  const part = foldGroup(tba, USE);
  assert.equal(part.hidden, false);
  assert.equal(part.count, 1);
  assert.equal(part.folded, 2);
  assert.equal(part.message, "1 class your programs use has no set time (TBA): 93-861 A. Build asks once whether to place students in them, and the answer is kept for the term on the Build page.");
  assert.deepEqual(part.examples, [TBA_93861.message]);
  assert.deepEqual(foldGroup({ ...tba, count: 2, marks: [TBA_90700.about, UNITS_90898.about] }, USE).hidden, true);
  const other = { type: "other", count: 3, message: "3 other note(s).", examples: [UNITS_90898.message, NONE_90727.message, ALWAYS[0].message], marks: [UNITS_90898.about, NONE_90727.about, null] };
  assert.deepEqual(foldGroup(other, USE), { hidden: false, count: 2, message: "2 other note(s).", examples: [NONE_90727.message, ALWAYS[0].message], folded: 1 });
  // no marks, marks of another length, no programs, or a group that is not an inventory group: as it is
  for (const g of [{ ...tba, marks: undefined }, { ...tba, marks: tba.marks.slice(1) }]) assert.equal(foldGroup(g, USE).folded, 0);
  assert.equal(foldGroup(tba, null).count, 3);
  const room = { type: "room_smaller", count: 1, message: "m", examples: ["e"], marks: [UNITS_90898.about] };
  assert.deepEqual(foldGroup(room, USE), { hidden: false, count: 1, message: "m", examples: ["e"], folded: 0 });
});

test("parseAbout keeps a known kind with bounded strings and drops anything else", () => {
  assert.deepEqual(parseAbout({ kind: "tba", section: "90-700 A", extra: 1 }), { kind: "tba", section: "90-700 A" });
  assert.equal(parseAbout({ kind: "student", section: "x" }), undefined);
  assert.equal(parseAbout(null), undefined);
  assert.equal(parseAbout([]), undefined);
  assert.deepEqual(parseAbout({ kind: "tba", section: "x".repeat(61) }), { kind: "tba" });
  const many = Array.from({ length: 51 }, (_, i) => `90-${i} A`);
  assert.deepEqual(parseAbout({ kind: "room_unknown", room: "DNM DNM", sections: many }), { kind: "room_unknown", room: "DNM DNM" });
  assert.deepEqual(parseAbout({ kind: "room_unknown", room: "R", sections: ["a", 3] }), { kind: "room_unknown", room: "R" });
  assert.deepEqual([...INVENTORY_KINDS], ["tba", "units", "room_unknown", "no_meeting"]);
});

test("the inventory kinds are the converter's own (scheduler/ingest.py INVENTORY_KINDS)", async () => {
  const { readFileSync } = await import("node:fs");
  const py = readFileSync(new URL("../../scheduler/ingest.py", import.meta.url), "utf8");
  assert.match(py, /INVENTORY_KINDS = \("tba", "units", "room_unknown", "no_meeting"\)/);
});

test("the convert snapshot reads a mark by the same rule (convert-snapshot.ts snapshotAbout)", async () => {
  const { snapshotAbout } = await import("./convert-snapshot.ts");
  const samples = [
    { kind: "tba", section: "90-700 A", extra: 1 },
    { kind: "student", section: "x" },
    null,
    [],
    "tba",
    { kind: "tba", section: "x".repeat(61) },
    { kind: "room_unknown", room: "DNM DNM", sections: Array.from({ length: 51 }, (_, i) => `90-${i} A`) },
    { kind: "room_unknown", room: "BH A53", sections: ["90-825 A"] },
    { kind: "room_unknown", room: "R", sections: ["a", 3] },
    { kind: "units", section: " ", room: "y".repeat(81) },
    { kind: "no_meeting", section: "90-727 A" },
  ];
  for (const v of samples) assert.deepEqual(snapshotAbout(v), parseAbout(v), JSON.stringify(v));
});
