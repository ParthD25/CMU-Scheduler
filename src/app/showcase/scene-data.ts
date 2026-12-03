// The /showcase scene's content: a synthetic week, the four school workbooks it is built from, and the figures of the
// F26 Set B fixture. Course numbers are the fixture's; no student, instructor or staff name appears anywhere here.
import type { TimetableBlock } from "@/components/Timetable";

/** Where the figures come from. showcase.test.mjs pins each one to tests/test_live_setb.py. 2026-11-14: no switch
 *  named; the "Allow seats over the max" switch is gone (2026-11-10) and the default build is the only build.
 *  2026-11-20: a build keeps the Master sheet's own placements where they are, also past a room (the fire limit of
 *  #144 now moves only the other locked rows: the owner's later decision), so with the two room recommendations
 *  accepted every Master row stays. Before: 3,695 kept, 72 placed, 22 left (13 of them rows
 *  of 94-804 B1 taken out of HBH A301's full Friday block). After: 3,708 kept, 72 placed, 9 left, and that room is
 *  shown as OVER ROOM at 163 / 150. 2026-11-20, the exemptions slice: Upload asks about the 19 MS-DA students the
 *  Master sheet gives a 90-711 letter while their Curriculum map lists 90-777 only; answered "they take 90-777" (the
 *  fixture's answer), their 19 letters are not kept: 3,689 kept, 72 placed, 9 left, 36 Friday overlaps. */
export const FIGURES_SOURCE = "F26 Set B fixture (synthetic)";

export const FIGURES = {
  requests: 3770,
  keptFromMaster: 3689,
  placedByEngine: 72,
  leftForAPerson: 9,
  monThuConflicts: 0,
  fridayOverlaps: 36,
} as const;

export const FIGURE_ROWS: { value: number; label: string; note?: string }[] = [
  { value: FIGURES.requests, label: "course requests" },
  { value: FIGURES.keptFromMaster, label: "kept from the Master sheet" },
  { value: FIGURES.placedByEngine, label: "placed by the engine" },
  { value: FIGURES.leftForAPerson, label: "left for a person", note: "8 with no seat, 1 Monday–Thursday deadlock" },
  { value: FIGURES.monThuConflicts, label: "Monday–Thursday conflicts" },
  { value: FIGURES.fridayOverlaps, label: "Friday overlaps, allowed" },
];

/** The four workbooks, top of the stack first (the labels' order, top to bottom). */
export const SHEETS = [
  { n: "01", name: "Master sheet", spec: "students and their section letters" },
  { n: "02", name: "Conflict Sheets", spec: "meeting times and either/or groups" },
  { n: "03", name: "Curriculum map", spec: "each program’s core courses" },
  { n: "04", name: "Room capacity", spec: "seats per room" },
] as const;

/** The week's hours in the scene (compact timetable: 28 px an hour). */
export const WEEK = { hourPx: 28, dayStart: 9, dayEnd: 18 } as const;

const at = (h: number, m = 0) => h * 60 + m;
const pair = (days: string, id: string, start: number, end: number, label: string, mini: TimetableBlock["mini"]) =>
  [...days].map((day) => ({ id: `${id}-${day}`, day, start, end, label, mini }));

/** The assembled week. 90-819 B (Thursday afternoon) is drawn on top of the grid by the scene, so it can move. */
export const WEEK_BLOCKS: TimetableBlock[] = [
  ...pair("MW", "94700", at(9, 30), at(10, 50), "94-700 A1", "1"),
  ...pair("MW", "95796", at(11), at(12, 20), "95-796 B", "F"),
  ...pair("MW", "90711", at(14), at(15, 20), "90-711 A2", "2"),
  ...pair("TR", "95703", at(9, 30), at(10, 50), "95-703 A", "F"),
  ...pair("TR", "90777", at(11), at(12, 20), "90-777 A1", "1"),
  ...pair("T", "95888", at(14), at(15, 20), "95-888 B1", "2"),
  // Friday: two meetings overlap, side by side; allowed (the owner's rule, 2026-11-05)
  { id: "94806-F", day: "F", start: at(10), end: at(11, 50), label: "94-806 C", mini: "F" },
  { id: "95891-F", day: "F", start: at(10, 30), end: at(12, 20), label: "95-891 A", mini: "1" },
];

/** The clash beat: 90-819 A lands on Tuesday over 90-777 A1 (Monday–Thursday: not allowed) and moves to its
 *  sibling section, 90-819 B on Thursday afternoon. Day index 0 = Monday. */
export const CLASH = {
  from: { label: "90-819 A", day: 1, start: at(11), end: at(12, 20) },
  to: { label: "90-819 B", day: 3, start: at(15, 30), end: at(16, 50) },
} as const;

export const STAGES = [
  "The week, assembled: a first-semester schedule for one program, Monday to Friday.",
  "The four school workbooks lift off it: the Master sheet, the Conflict Sheets, the Curriculum map and Room capacity.",
  "They drop back in and the courses land. One section clashes with another on a Tuesday, so the student moves to a sibling section on Thursday.",
  "The figures land: every request accounted for.",
  "Every placement can be moved, locked or restored, and each change is kept as a version.",
] as const;
