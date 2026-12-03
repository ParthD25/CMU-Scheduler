// Advisor scope (brief 4): pure, shared by the routes, the advisor page and node:test. What an advisor may see of a
// run (their programs' students and rows, plus the sections those students can use with seat counts but no other
// student's identity), and what they may ask to change: one student's section, within the same course or an
// alternative the engine allows (an applying "course A or course B" group), never into a time conflict and never
// past a section's max. The server runs the same checks again when the request is made and when Erin approves it.
import { alternatesFor, alternatesLine } from "./alternates";
import { shortNameOf } from "./assistant-plan";
import { clash, exemptCourses, fillOptions, groupState, groupsFor, hardConflicts, pairOf, requirementDropKey, requirementsOf, sectionMap, setsFor, STOPPED_PREFIX } from "./final-check";
import { type SeatSide, hasSeat, seatSide, seatText, seatsLeftOf, sectionGroupLoads } from "./over-max";
import { UNMET_MARK } from "./problem-id";
import { buildMayFill, isZSection, TBA_LEFT_OUT, zOnlyReason } from "./section-kind";
import { meets } from "./timetable";
import type { Assignment, Dataset, Mini, Program, Student, SuggestedAlternate, Unplaced } from "./types";
import { isBelowTarget, studentUnits, type StudentUnits } from "./units";

export interface ScopedSection {
  key: string;
  course: string;
  section: string;
  title: string;
  /** Round 2 (2026-10-31): the office's short name for the course ("ODI"), so the schedule's own answers read "ODI C". */
  shortName?: string;
  units: number;
  mini: Mini;
  meetings: Dataset["sections"][number]["meetings"];
  capacity: number;
  /** Seats taken: held elsewhere plus every student this run places here (a count, never who). */
  load: number;
  /** Seats left on the side that binds (round 2 review, 2026-10-31, #114): the own max, or the room's pool when that is
   *  tighter, as the request form's changeTargets reads it; null with no max. */
  seatsLeft: number | null;
  /** Round 2 review: that side (over-max.ts seatSide): its load and limit, and, when the room binds, the sections counted
   *  with it that this view shows (a section outside the view is counted, never named). Missing on a view built by
   *  hand: the own numbers. */
  seat?: SeatSide;
  /** Round 2 review: the room's pool is the side that binds (also when every section counted with it is outside the view). */
  roomShared?: true;
}

export interface ScopedView {
  /** PR 4a.1: the saved room seats could not be read, so no section's seats left are shown ("seats unknown") */
  seatsUnknown?: true;
  /** Granted programs that are in the dataset, with their cores and unit targets. */
  programs: Program[];
  /** Granted programs the term's files do not have (renamed or removed): shown, never guessed. */
  missingPrograms: string[];
  students: Student[];
  exemptions: Record<string, string[]>;
  assignments: Assignment[];
  unplaced: Unplaced[];
  /** Sections of the courses the granted programs and their students use (every section of the term with
   *  `allSections`, the staff view). */
  sections: ScopedSection[];
}

export interface ScopedViewOptions {
  /** Staff only (round 8.1): keep every section of the term, not just the courses a program lists or a student is
   *  placed in or needs. A section no program lists can still be over its max (it shares a room and time with one
   *  that is placed in, or students are already enrolled in it), and staff Ask counts it as the Dashboard does. The
   *  advisor views never set it. */
  allSections?: boolean;
}

const keyOf = (s: { course: string; section: string }) => `${s.course} ${s.section}`;

/** Everything an advisor for `granted` may see of this run. Nothing of any other program leaves the server. Staff pass
 *  every program of the term and `{ allSections: true }`. */
export function scopedView(
  dataset: Dataset,
  assignments: readonly Assignment[],
  unplaced: readonly Unplaced[],
  granted: readonly string[],
  opts: ScopedViewOptions = {},
): ScopedView {
  const want = new Set(granted);
  const programs = dataset.programs.filter((p) => want.has(p.name));
  const present = new Set(programs.map((p) => p.name));
  for (const s of dataset.students) if (want.has(s.program)) present.add(s.program);
  const missingPrograms = granted.filter((p) => !present.has(p));
  const students = dataset.students.filter((s) => want.has(s.program));
  const ids = new Set(students.map((s) => s.andrewId));
  const mine = assignments.filter((a) => ids.has(a[0]));
  const myUnplaced = unplaced.filter((u) => ids.has(u[0]));
  const courses = new Set<string>();
  for (const p of programs) {
    for (const c of p.coreCourses) courses.add(c);
    for (const g of groupsFor(dataset, p.name)) for (const c of g.courses) courses.add(c);
  }
  for (const r of mine) courses.add(r[1]);
  for (const r of myUnplaced) courses.add(r[1]);
  // round 9: the courses they are exempt from too, so the page counts those units toward the target (units.ts)
  for (const id of ids) for (const c of dataset.exemptions[id] ?? []) courses.add(c);
  const loads = sectionGroupLoads(dataset.sections, assignments); // every student counts toward a seat, by number only
  const inView = (s: { course: string }) => opts.allSections || courses.has(s.course);
  const shown = new Set(dataset.sections.filter(inView).map(keyOf));
  const sections = dataset.sections
    .filter(inView)
    .map((s): ScopedSection => {
      const key = keyOf(s);
      const g = loads.get(key);
      const load = g?.load ?? s.enrolled ?? 0;
      const side = g ? seatSide(g) : null;
      return {
        key,
        course: s.course,
        section: s.section,
        title: s.title,
        ...(shortNameOf(s.shortName) ? { shortName: shortNameOf(s.shortName) } : {}),
        units: s.units,
        mini: s.mini,
        meetings: s.meetings,
        capacity: s.capacity,
        load,
        // round 2 review (2026-10-31, #114): the room's pool counts here too, so Ask, the advisor page's table and the
        // request form (changeTargets) agree on a section whose room is full; it was the own max only
        seatsLeft: g ? seatsLeftOf(g) : s.capacity ? s.capacity - load : null,
        ...(side ? { seat: { ...side, sharedWith: side.sharedWith.filter((k) => shown.has(k)) } } : {}),
        ...(side?.sharedWith.length ? { roomShared: true as const } : {}),
      };
    });
  const exemptions: Record<string, string[]> = {};
  for (const id of ids) if (dataset.exemptions[id]?.length) exemptions[id] = [...dataset.exemptions[id]];
  return { programs, missingPrograms, students, exemptions, assignments: mine, unplaced: myUnplaced, sections };
}

/** PR 4a.1: `view` with every seat count withheld (the saved room seats could not be read): never the run's own seats,
 *  which can be higher than a room's now. */
export function withSeatsUnknown(view: ScopedView): ScopedView {
  const sections = view.sections.map((s) => {
    const out: ScopedSection = { ...s, seatsLeft: null };
    delete out.seat;
    delete out.roomShared;
    return out;
  });
  return { ...view, seatsUnknown: true, sections };
}

/** Round 9: the advisor view's units against the program's core unit target, by student. */
export interface ViewUnits {
  byStudent: Map<string, StudentUnits>;
  /** Students below their target, in the sheet's order. */
  below: StudentUnits[];
  /** Whether any of the view's programs has a target (none: the column shows units only, and no warning). */
  hasTargets: boolean;
}

/**
 * Units in the advisor view (round 9): the ONE formula of units.ts (units + freed - target) over the scoped view, which
 * has everything it reads: the students, their rows, their exemptions, the sections of those courses (their units) and
 * the programs with their targets (the ones the run was built with, which carry the term's targets set on Build).
 */
export function viewUnits(view: Pick<ScopedView, "programs" | "students" | "exemptions" | "assignments" | "sections">): ViewUnits {
  // studentUnits reads only these fields of a dataset; a scoped section has the course, section and units it needs
  const ds = { programs: view.programs, students: view.students, exemptions: view.exemptions, sections: view.sections } as unknown as Dataset;
  const rows = studentUnits(ds, view.assignments);
  return {
    byStudent: new Map(rows.map((r) => [r.andrewId, r])),
    below: rows.filter((r) => isBelowTarget(r.vsTarget)),
    hasTargets: view.programs.some((p) => (p.coreUnitTarget ?? 0) > 0),
  };
}

/** "36 / 48" (units placed plus units freed by exemptions, over the target), or "36" with no target. */
export const unitsCell = (u: Pick<StudentUnits, "units" | "freed" | "target">): string => `${u.units + u.freed}${u.target ? ` / ${u.target}` : ""}`;

/** "Below target by 12", or null when the student is at or above it (or there is no target). */
export const belowTargetText = (u: Pick<StudentUnits, "vsTarget">): string | null => (isBelowTarget(u.vsTarget) ? `Below target by ${-(u.vsTarget as number)}` : null);

/** "3 students below the unit target" (1 student). */
export const belowTargetLine = (n: number): string => `${n} ${n === 1 ? "student" : "students"} below the unit target`;

/** Round 9 (QA A11): the schedule's search, by Andrew ID or name. Every word typed must appear in the student's ID or
 *  name (any case, extra spaces ignored), so "x00000001", "student 001" and "001 test" find the same row; an empty
 *  search finds everyone. */
export function matchesStudent(st: Pick<Student, "andrewId" | "name">, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = `${st.andrewId} ${st.name ?? ""}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

/** Round 9 (review): the schedule's line when no row is left. With "Show only these" on (`belowOnly`), a student who
 *  matches the search but is not below the unit target was hidden by that filter, not by the search, so the line says
 *  so instead of "No student … matches". */
export function scheduleEmptyText(students: readonly Pick<Student, "andrewId" | "name">[], query: string, belowOnly: boolean): string {
  const q = query.trim();
  if (!q) return "No students in your programs this term.";
  if (belowOnly && students.some((st) => matchesStudent(st, q))) return `No student below the unit target matches “${q}”. Choose “Show all students” to see the rest.`;
  return `No student's Andrew ID or name matches “${q}”.`;
}

/** Round 9 (QA A10): said where the program workbook would be when the advisor's access has downloads off. */
export const DOWNLOADS_OFF = "Downloads are off for your access. Ask the scheduling team if you need a file.";

/** Student ids of the granted programs (the server's 403 gate for every student-scoped request). */
export const scopedStudentIds = (dataset: Dataset, granted: readonly string[]): Set<string> => {
  const want = new Set(granted);
  return new Set(dataset.students.filter((s) => want.has(s.program)).map((s) => s.andrewId));
};

export type TargetVerdict = "ok" | "current" | "conflict" | "full";

export interface ChangeTarget {
  key: string;
  course: string;
  section: string;
  times: string[];
  mini: Mini;
  /** this section alone: held elsewhere plus placed here */
  load: number;
  capacity: number;
  /** Issue #114: the sections meeting in its room at its time, counted with it (empty when it has the room to itself),
   *  their load together and the pooled limit (0: none, or "check the data"; the own max alone gates then). */
  sharedWith: string[];
  groupLoad: number;
  sharedMax: number;
  /** round 2 (#114): the room and its seats (0 = unknown) when it shares it, so a refusal names them */
  room: string;
  roomSeats: number;
  /** the smaller remainder of the own max and the pool (issue #114); null with no max */
  seatsLeft: number | null;
  verdict: TargetVerdict;
  /** Section keys the student's week would clash with (verdict "conflict"). */
  conflictsWith: string[];
}

/** The course itself plus the alternatives an applying "course A or course B" group allows for this student. */
export function alternativeCourses(dataset: Dataset, student: Student, course: string, assignments: readonly Assignment[]): string[] {
  const exempt = new Set(dataset.exemptions[student.andrewId] ?? []);
  const held = new Set(assignments.filter((a) => a[0] === student.andrewId && a[1] !== course).map((a) => a[1]));
  const out = [course];
  for (const g of groupsFor(dataset, student.program)) {
    if (!g.courses.includes(course)) continue;
    for (const c of g.courses) if (c !== course && !exempt.has(c) && !held.has(c) && !out.includes(c)) out.push(c);
  }
  return out;
}

/**
 * Every section an advisor may ask for, for one student's course: the course's own sections and those of its
 * alternatives, each with a live seat count and a verdict. Blocked verdicts stay listed so the advisor sees why.
 */
export function changeTargets(
  dataset: Dataset,
  assignments: readonly Assignment[],
  andrewId: string,
  course: string,
): { current: string | null; courses: string[]; targets: ChangeTarget[] } {
  const student = dataset.students.find((s) => s.andrewId === andrewId);
  if (!student) return { current: null, courses: [], targets: [] };
  const current = assignments.find((a) => a[0] === andrewId && a[1] === course)?.[2] ?? null;
  const courses = alternativeCourses(dataset, student, course, assignments);
  const loads = sectionGroupLoads(dataset.sections, assignments);
  const week = assignments.filter((a) => a[0] === andrewId && a[1] !== course);
  // Round 2 review (2026-10-31): any other target is read with this student's seat in `course` given back first, as
  // the change does (and Python preview_move): a move between two sections sharing one room leaves it as full as before,
  // so it is not refused as "full" for the seat the student already holds there.
  const without = current ? sectionGroupLoads(dataset.sections, assignments.filter((a) => !(a[0] === andrewId && a[1] === course))) : loads;
  const targets = dataset.sections
    .filter((s) => courses.includes(s.course))
    .map((s): ChangeTarget => {
      const key = keyOf(s);
      const g = (key === current ? loads : without).get(key)!;
      const trial: Assignment[] = [...week, [andrewId, s.course, key, false]];
      const conflictsWith = hardConflicts(dataset, trial)
        .filter(([, a, b]) => a === key || b === key)
        .map(([, a, b]) => (a === key ? b : a));
      // issue #114: full when the own max or the room's pool has no seat (over-max.ts hasSeat)
      const verdict: TargetVerdict = key === current ? "current" : conflictsWith.length ? "conflict" : hasSeat(g) ? "ok" : "full";
      return {
        key,
        course: s.course,
        section: s.section,
        times: meets(s),
        mini: s.mini,
        load: g.load,
        capacity: s.capacity,
        sharedWith: g.sharedWith,
        groupLoad: g.groupLoad,
        sharedMax: g.sharedMax,
        room: g.room,
        roomSeats: g.roomSeats,
        seatsLeft: seatsLeftOf(g),
        verdict,
        conflictsWith,
      };
    })
    .sort((a, b) => a.key.localeCompare(b.key));
  return { current, courses, targets };
}

export type ChangeKind = "move" | "add" | "switch";

/** `load` / `capacity` on success: the section's own numbers (the request record and the "seats" reply print them as
 *  before issue #114; the refusal alone names a pool, through seatText). */
export type ChangeCheck =
  | { ok: true; from: string | null; toCourse: string; kind: ChangeKind; load: number; capacity: number }
  | { ok: false; reason: string };

/** The one refusal for a target that isn't a section of the course or of an alternative the engine allows. */
export const notASection = (to: string, course: string) => `${to} is not a section of ${course} or of an alternative the engine allows.`;

/** The same gate at request time and at approval time (seats and conflicts are re-read from the current state). */
export function checkChangeRequest(
  dataset: Dataset,
  assignments: readonly Assignment[],
  unplaced: readonly Unplaced[],
  req: { student: string; course: string; to: string },
): ChangeCheck {
  const student = dataset.students.find((s) => s.andrewId === req.student);
  if (!student) return { ok: false, reason: `${req.student} is not a student in this run.` };
  const inPlan = [...assignments, ...unplaced].some((r) => r[0] === req.student && r[1] === req.course);
  if (!inPlan) return { ok: false, reason: `${req.course} is not in ${req.student}'s plan this term.` };
  const { current, courses, targets } = changeTargets(dataset, assignments, req.student, req.course);
  // One answer for a section that doesn't exist and one of a course outside this student's options (round 5): an
  // advisor can't map other programs' sections by trying keys.
  const target = dataset.sections.find((s) => keyOf(s) === req.to);
  const t = target && courses.includes(target.course) ? targets.find((x) => x.key === req.to) : undefined;
  if (!target || !t) return { ok: false, reason: notASection(req.to, req.course) };
  if (t.verdict === "current") return { ok: false, reason: `${req.student} is already in ${req.to}.` };
  if (t.verdict === "conflict") return { ok: false, reason: `${req.to} clashes with ${t.conflictsWith.join(", ")} in this student's week.` };
  if (t.verdict === "full") return { ok: false, reason: `${req.to} is full (${seatText(t)}); a section can't go over its max.` };
  const kind: ChangeKind = target.course !== req.course ? "switch" : current ? "move" : "add";
  return { ok: true, from: current, toCourse: target.course, kind, load: t.load, capacity: t.capacity };
}

/** The new state once a request is approved: the pair moves (or the alternative replaces it), locked so re-runs keep it
 *  (unless it returns to the run's first-version section: store.createVersion then restores that version's flag, #118).
 *  Round 4 (review, 2026-11-22): with the run's `dataset`, the student's rows are then read as Mark final reads them
 *  (reconcileRequirements), so a switch that met one cell lists another cell the dropped course met, and a row whose
 *  cell the change met goes. Every other student's rows stay as they are. Round 9: `placeTba`, the run's answer to the
 *  TBA question (run.settings.placeTba; missing reads as yes, as the move op reads it), as reconcileRequirements reads it. */
export function applyChange(
  assignments: readonly Assignment[],
  unplaced: readonly Unplaced[],
  c: { student: string; course: string; toCourse: string; to: string },
  dataset?: Dataset,
  placeTba = true,
): { assignments: Assignment[]; unplaced: Unplaced[] } {
  const drop = new Set([pairOf(c.student, c.course), pairOf(c.student, c.toCourse)]);
  const kept = assignments.filter((a) => !drop.has(pairOf(a[0], a[1])));
  const next: Assignment[] = [...kept, [c.student, c.toCourse, c.to, true]];
  const rows = unplaced.filter((u) => !drop.has(pairOf(u[0], u[1])));
  return { assignments: next, unplaced: dataset ? reconcileRequirements(dataset, next, rows, c.student, placeTba) : rows };
}

// ---- Round 4 (review, 2026-11-22): one student's requirement rows after a saved hand change ------------------------

/** How the first sentence of the "requirement not met" row a saved hand change writes ends: engine.UNMET_SAVED_END. A
 *  build's row ends it with UNMET_HEAD_END instead. */
export const UNMET_SAVED_END = ", and had no course for it when a change was saved.";
/** engine.UNMET_HEAD_END: how the first sentence of a build's "requirement not met" row ends. */
export const UNMET_HEAD_END = ", and the build added no course for it.";

/** "A", "A and B", "A, B and C" (models.and_join). */
const andJoin = (items: readonly string[]): string => (items.length === 1 ? items[0] : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

type Taken = readonly (readonly [readonly string[], readonly string[]])[];

/** engine._taken_sentences: one sentence per set of held courses (`taken`: [courses of a requirement, the courses the
 *  student holds that each of them is an alternative to]): adding one would be a second course of one requirement. */
function takenSentences(taken: Taken): string {
  let text = "";
  for (const [courses, held] of taken) {
    const [are, each] = courses.length === 1 ? ["is an alternative", "it"] : ["are alternatives", "each"];
    text += ` ${andJoin(courses)} ${are} to ${andJoin(held)}, which the student already takes, so ${each} would be a second course of one requirement.`;
  }
  return text;
}

/** engine.unmet_saved_reason: the reason of the row a saved hand change writes for a requirement it left with no course.
 *  The courses that meet it, that the student had no course for it when the change was saved, then takenSentences.
 *  Facts true when the change was saved, and no advice. */
export function unmetSavedReason(options: readonly string[], taken: Taken = []): string {
  return `${UNMET_MARK} this student still needs ${options.join(" or ")}${UNMET_SAVED_END}${takenSentences(taken)}`;
}

/** One requirement of a student as Mark final reads it: the courses that meet it (`members`; a row under any of them
 *  lists it), and the courses a row for it names (`options`: the course itself, a cell's pick, else fillOptions). */
interface Owed {
  members: string[];
  options: string[];
}

/** overrides._Unmet: a requirement with no course now, with what its row says about the courses the student holds:
 *  `taken`, per option, the held courses it is an alternative to; `held`, one entry per set of them. */
interface Unmet extends Owed {
  taken: Map<string, string[]>;
  held: [string[], string[]][];
}

/** Every sentence takenSentences writes holds these words, and no other sentence of a "requirement not met" reason does
 *  (a build's later ones: a released lock, an untried course, the default, a course with no section). */
const TAKEN_WORDS = "which the student already takes";

/** overrides._owed: requirementsOf's definite courses, then the cells it reads (every state but "exempt" and
 *  "replaced"), in groupsFor order. */
function owedOf(ds: Dataset, andrewId: string): Owed[] {
  const st = ds.students.find((s) => s.andrewId === andrewId);
  if (!st) return [];
  const out: Owed[] = requirementsOf(ds, andrewId, st.program).definite.map((c) => ({ members: [c], options: [c] }));
  for (const g of groupsFor(ds, st.program)) {
    const [state, pick] = groupState(ds, andrewId, g);
    if (state === "exempt" || state === "replaced") continue;
    out.push({ members: [...g.courses], options: state === "pick" ? [pick] : fillOptions(ds, andrewId, g) });
  }
  return out;
}

/** engine._taken_alternatives: every course the student holds (`mine`) that an either-or set of theirs (setsFor) lists
 *  as an alternative to `course`, in the sets' order, each once. */
function takenAlternatives(ds: Dataset, andrewId: string, course: string, mine: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const g of setsFor(ds, andrewId)) {
    if (!g.courses.includes(course)) continue;
    for (const c of g.courses) if (c !== course && mine.has(c) && !out.includes(c)) out.push(c);
  }
  return out;
}

const coursesOf = (assignments: readonly Assignment[], andrewId: string): Set<string> =>
  new Set(assignments.filter((a) => a[0] === andrewId).map((a) => a[1]));

/** Whether `course` meets at least one of the requirements in `owed` and each of those has a course in `mine`. */
const metOnly = (owed: readonly Owed[], mine: ReadonlySet<string>, course: string): boolean => {
  const holders = owed.filter((r) => r.members.includes(course));
  return holders.length > 0 && holders.every((r) => r.members.some((c) => mine.has(c)));
};

/** overrides.row_for_met_requirement: whether a row of the student under `course` lists only requirements they hold a
 *  course of in `assignments`. A row under a course no requirement holds (an elective, a released lock of another
 *  course) is never one. The save gate takes such a row going out of a hand edit (store.ts checkEdit). */
export function rowForMetRequirement(ds: Dataset, assignments: readonly Assignment[], andrewId: string, course: string): boolean {
  return metOnly(owedOf(ds, andrewId), coursesOf(assignments, andrewId), course);
}

/** overrides._unmet_now: the student's requirements (owedOf order) with no course in `mine`. */
function unmetNow(ds: Dataset, andrewId: string, owed: readonly Owed[], mine: ReadonlySet<string>): Unmet[] {
  const out: Unmet[] = [];
  for (const { members, options } of owed) {
    if (members.some((c) => mine.has(c))) continue;
    const taken = new Map(options.map((c) => [c, takenAlternatives(ds, andrewId, c, mine)]));
    const byHeld = new Map<string, [string[], string[]]>();
    for (const c of options) {
      const held = taken.get(c) ?? [];
      if (!held.length) continue;
      const key = held.join("\u0000");
      const entry = byHeld.get(key) ?? [[], held];
      entry[0].push(c);
      byHeld.set(key, entry);
    }
    out.push({ members, options, taken, held: [...byHeld.values()] });
  }
  return out;
}

/** overrides._unmet_words: a row's "requirement not met" words (its reason from UNMET_MARK on: a Build page puts a
 *  released row's clash in front of them), or null for any other row. */
const unmetWords = (reason: string): string | null => {
  const at = reason.indexOf(UNMET_MARK);
  return at < 0 ? null : reason.slice(at);
};

/** overrides._names: whether a row's "requirement not met" words are true of `r` now: exactly its options as the courses
 *  still needed, and what they say about the courses the student takes is r.held. A build's row may say more after
 *  that (facts about that build); a row a saved change wrote says nothing more. */
function names(words: string, r: Unmet): boolean {
  const head = `${UNMET_MARK} this student still needs ${r.options.join(" or ")}`;
  const said = takenSentences(r.held);
  if (words === `${head}${UNMET_SAVED_END}${said}`) return true;
  const lead = `${head}${UNMET_HEAD_END}${said}`;
  return words.startsWith(lead) && !words.slice(lead.length).includes(TAKEN_WORDS);
}

/** engine.HELD_ALTERNATIVE and the colon after it: how the engine's rows that say the student holds a section or course
 *  start (heldClaim). */
const HELD_MARK = "already has an alternative: ";

/** overrides.held_claim (round 6, review 2026-11-22): whether what a row under `course` says the student holds is true
 *  now (`week`: their own assignment rows), or null when it says nothing of the kind. The engine's rows that say so are
 *  its HELD_MARK ones, wherever they start (a Build page puts a released row's clash in front): "{H}, an alternative to
 *  {course} in the files, is already placed (locked)" (engine.held_alternative_reason, and the fire limit's row,
 *  engine.fire_held_reason or its words before round 7) is true while the student holds section H, locked; "the files
 *  give this student {X} in the same requirement, so the locked {course} row" while they hold a section of X. Each is
 *  read with its switch or without (round 7: the build writes a switch only when Review takes it). */
export function heldClaim(week: readonly Assignment[], course: string, reason: string): boolean | null {
  const at = reason.indexOf(HELD_MARK);
  if (at < 0) return null;
  const words = reason.slice(at + HELD_MARK.length);
  const given = "the files give this student ";
  if (words.startsWith(given)) {
    const end = words.indexOf(` in the same requirement, so the locked ${course} row`);
    return end < 0 ? null : week.some((a) => a[1] === words.slice(given.length, end));
  }
  const end = words.indexOf(`, an alternative to ${course} in the files, is already placed (locked)`);
  if (end < 0) return null;
  const held = words.slice(0, end);
  return week.some((a) => a[2] === held && a[3]);
}

type Secs = ReturnType<typeof sectionMap>;

/** validator.refuses_course (round 7, review 2026-11-22): whether Review refuses the student every section of `course`
 *  whatever the seats and the times, given the courses of their week (`week`): they hold none of it, and they are
 *  exempt from it or it would be a second course of one requirement with a course they hold. */
export function refusesCourse(ds: Dataset, andrewId: string, course: string, week: ReadonlySet<string>): boolean {
  if (week.has(course)) return false;
  return exemptCourses(ds, andrewId).has(course) || takenAlternatives(ds, andrewId, course, week).length > 0;
}

/** validator.switch_refused (round 7): whether Review refuses every change that drops course `drop` (null: nothing)
 *  from the student's week (`week`: course -> section key) and adds a section of `course`: refusesCourse on the week
 *  without `drop`, or every section of `course` meets one of the rest Monday to Thursday. A course they still hold is
 *  no switch, and a course with no section can't be added. The seats are a person's to confirm, so they are not read. */
export function switchRefused(ds: Dataset, andrewId: string, course: string, week: ReadonlyMap<string, string>, drop: string | null, secs: Secs = sectionMap(ds)): boolean {
  const rest = [...week].filter(([c]) => c !== drop);
  const courses = new Set(rest.map(([c]) => c));
  if (courses.has(course) || refusesCourse(ds, andrewId, course, courses)) return true;
  return ds.sections
    .filter((s) => s.course === course)
    .every((s) => rest.some(([, k]) => {
      const other = secs.get(k);
      return !!other && clash(s, other);
    }));
}

const BLOCKED_BY = "blocked by ";
const LOCKED_NOTE = " (locked)";
const PICK_NOTE = " (an 'either' pick; ";
/** overrides._CLASHED_WITH (round 8, J7): how a Build page names the locked row a released one clashed with
 *  (build-schedule-seed.ts markReleasedUnplaced). */
const CLASHED_WITH = " clashed with ";
const ALNUM = /[A-Za-z0-9]/;

/** overrides._key_at: the longest section key of `keys` that `text` holds from `at` on, followed by its end or by a
 *  character that is no ASCII letter or digit; null when there is none. */
function keyAt(keys: readonly string[], text: string, at: number): string | null {
  let found: string | null = null;
  for (const k of keys) {
    const end = at + k.length;
    if (text.startsWith(k, at) && (end === text.length || !ALNUM.test(text[end])) && (found === null || k.length > found.length)) found = k;
  }
  return found;
}

/** overrides.named_blockers (round 7, review 2026-11-22): every section key the "blocked by" lists of a reason name, in
 *  their order (engine._unplaced_reason's seat and clash rows, each blocker as engine._blocker_name writes it: its key,
 *  then " (locked)" or " (an 'either' pick; ...)", and ", " before the next). A list ends at the first word that is
 *  not one of `keys`, the dataset's section keys. Round 8 (J7): first, the locked row a Build page's released row says
 *  it clashed with ("... clashed with 94-700 A (...) and was not kept; ..."). */
export function namedBlockers(keys: Iterable<string>, reason: string): string[] {
  const inText = [...keys].filter((k) => reason.includes(k));
  const out: string[] = [];
  const clashAt = reason.indexOf(CLASHED_WITH);
  const clashed = clashAt >= 0 ? keyAt(inText, reason, clashAt + CLASHED_WITH.length) : null;
  if (clashed !== null) out.push(clashed);
  for (let at = reason.indexOf(BLOCKED_BY); at >= 0; at = reason.indexOf(BLOCKED_BY, at + 1)) {
    let i = at + BLOCKED_BY.length;
    for (let key = keyAt(inText, reason, i); key !== null; key = keyAt(inText, reason, i)) {
      out.push(key);
      i += key.length;
      if (reason.startsWith(LOCKED_NOTE, i)) i += LOCKED_NOTE.length;
      else if (reason.startsWith(PICK_NOTE, i)) {
        const close = reason.indexOf(")", i);
        if (close < 0) break;
        i = close + 1;
      }
      if (!reason.startsWith(", ", i)) break;
      i += 2;
    }
  }
  return out;
}

const SWITCH_HEAD = "To switch, drop ";

/** overrides._advice_refused (round 7): whether a held row under `course` advises a hand action Review refuses the
 *  student now: "To switch, drop X and add {course} in Review." (X a section key or a course) when switchRefused
 *  refuses that switch on their week, or the fire limit's words before round 7, "add {course} by hand only if this
 *  student should take both", when it refuses the add. A row with no advice: false. */
function adviceRefused(ds: Dataset, andrewId: string, week: ReadonlyMap<string, string>, course: string, reason: string, secs: Secs): boolean {
  const at = reason.indexOf(SWITCH_HEAD);
  const end = at >= 0 ? reason.indexOf(` and add ${course} in Review.`, at) : -1;
  if (end >= 0) {
    const what = reason.slice(at + SWITCH_HEAD.length, end);
    return switchRefused(ds, andrewId, course, week, secs.get(what)?.course ?? what, secs);
  }
  if (reason.includes(`add ${course} by hand only if this student should take both`)) return switchRefused(ds, andrewId, course, week, null, secs);
  return false;
}

/** overrides.alternates_for with `place_tba` (round 9): alternatesFor's rows (every section but a Z section) of the
 *  sections the build may fill on the term's answer to the TBA question (buildMayFill). */
function fillableAlternates(ds: Dataset, assignments: readonly Assignment[], andrewId: string, course: string, placeTba: boolean): SuggestedAlternate[] {
  const alts = alternatesFor(ds, assignments, andrewId, course);
  if (placeTba) return alts;
  const secs = sectionMap(ds);
  return alts.filter((a) => buildMayFill(secs.get(a.key)!, false));
}

/** overrides._FREE_NOW (round 9, review 2026-11-23): how engine._unplaced_reason says that sections of the row's course
 *  are open to the student ("section B is free now"), at the start of the engine's words or after a "; ". */
const FREE_NOW = /(?:^|; )sections? (.+?) (?:is|are) free now(?=$|;)/;

/** overrides._free_now_false (round 9): whether a row's words call a section of `course` free now that the student
 *  could not take now: it meets their week Monday to Thursday, it has no seat, or it is no section the build may fill
 *  (a Z section; one with no set time when the term answered "no" to the TBA question, `placeTba`), by alternatesFor,
 *  the move op's own reading. A row that says nothing of the kind: false. */
function freeNowFalse(ds: Dataset, assignments: readonly Assignment[], andrewId: string, course: string, reason: string, placeTba: boolean): boolean {
  const m = FREE_NOW.exec(reason);
  if (!m) return false;
  const alts = new Map(fillableAlternates(ds, assignments, andrewId, course, placeTba).map((a) => [a.key, a]));
  return m[1].split(", ").some((letter) => {
    const a = alts.get(`${course} ${letter}`);
    return !a || !(a.fits && a.seat);
  });
}

/** overrides.fit_line (round 8, J7): the sentence a Build page's released row ends with, facts only: the sections of
 *  `course` that fit the student's week (alternatesLine's words), or "No other section of {course} fits this
 *  student's week." (its "move one of the clashing courses instead" named no move, and Review could refuse one). */
export function fitLine(course: string, alts: readonly SuggestedAlternate[], limit = 3): string {
  if (!alts.some((a) => a.fits)) return `No other section of ${course} fits this student's week.`;
  return alternatesLine(course, alts, limit);
}

/** overrides._split_line (round 8, J7): a row's words without the sentence a Build page put after them, and whether it
 *  had one. */
function splitLine(course: string, reason: string): [string, boolean] {
  const at = Math.max(reason.lastIndexOf(`. Sections of ${course} that fit this student's week: `), reason.lastIndexOf(`. No other section of ${course} fits this student's week`));
  return at < 0 ? [reason, false] : [reason.slice(0, at), true];
}

/** overrides._with_line (round 8, J7): a kept row's words with its Build page sentence read again on the student's week
 *  now (fitLine); none when Review refuses every section of the course (refusesCourse). */
function withLine(ds: Dataset, assignments: readonly Assignment[], andrewId: string, course: string, mine: ReadonlySet<string>, core: string, line: boolean, placeTba: boolean): string {
  if (!line || refusesCourse(ds, andrewId, course, mine)) return core;
  return `${core}. ${fitLine(course, fillableAlternates(ds, assignments, andrewId, course, placeTba))}`;
}

/** engine.HELD_ALTERNATIVE (heldClaim reads it with its colon: HELD_MARK). */
const HELD_ALTERNATIVE = "already has an alternative";
/** engine.NOT_OFFERED and engine.FULL_REASON. */
const NOT_OFFERED = "no sections offered this term";
const FULL_REASON = "no seat";

/** engine.held_alternative_reason: the row of a course whose alternative the student holds locked. */
const heldAlternativeReason = (held: string, course: string, withSwitch: boolean): string => {
  const text = `${HELD_ALTERNATIVE}: ${held}, an alternative to ${course} in the files, is already placed (locked), so ${course} was not added: a student takes one of them.`;
  return withSwitch ? `${text} To switch, drop ${held} and add ${course} in Review.` : text;
};

/** overrides.request_reason (round 8, J1): what the engine writes for a request of `course` that no requirement of the
 *  student owes, read on the saved rows: engine.held_alternative_reason while they hold a locked section of another
 *  course of a cell of their program that holds it (its switch only when Review takes it), else engine._unplaced_reason's
 *  words on their week now, each section the build may fill read by alternatesFor (the move op's reading of the week
 *  and the seats). Facts only. Round 9 (review, 2026-11-23): with the term's answer to the TBA question (`placeTba`):
 *  "no" leaves out a section with no set time, and the words say so (engine.left_out_clause, engine.closed_reason). */
export function requestReason(ds: Dataset, assignments: readonly Assignment[], andrewId: string, course: string, placeTba = true): string {
  const week = assignments.filter((a) => a[0] === andrewId);
  const at = new Map(week.map((a) => [a[1], a[2]]));
  const locked = new Set(week.filter((a) => a[3]).map((a) => a[1]));
  const secs = sectionMap(ds);
  const st = ds.students.find((s) => s.andrewId === andrewId);
  let held = "";
  for (const g of st ? groupsFor(ds, st.program) : []) {
    if (!g.courses.includes(course)) continue;
    const c = g.courses.find((x) => x !== course && at.has(x) && locked.has(x));
    if (c) {
      held = at.get(c)!;
      break;
    }
  }
  if (held) return heldAlternativeReason(held, course, !switchRefused(ds, andrewId, course, at, secs.get(held)!.course, secs));
  const all = ds.sections.filter((s) => s.course === course);
  if (!all.length) return NOT_OFFERED;
  if (!all.some((s) => buildMayFill(s, placeTba))) return all.every(isZSection) ? zOnlyReason(course, all.map((s) => s.section)) : `${course} ${TBA_LEFT_OUT}`;
  const alts = new Map(fillableAlternates(ds, assignments, andrewId, course, placeTba).map((a) => [a.key, a]));
  const options = all.filter((s) => alts.has(`${s.course} ${s.section}`));
  const parts: string[] = [];
  const free: string[] = [];
  const full: string[] = [];
  for (const s of options) {
    const a = alts.get(`${s.course} ${s.section}`)!;
    const names = a.conflicts.map((k) => `${k}${locked.has(secs.get(k)!.course) ? LOCKED_NOTE : ""}`);
    const blocked = names.length ? `blocked by ${names.join(", ")}` : "";
    if (a.seat) {
      if (blocked) parts.push(`${s.section} ${blocked}`);
      else free.push(s.section);
      continue;
    }
    full.push(s.section);
    parts.push(`${s.section} full (${a.seats})${blocked ? `, ${blocked}` : ""}`);
  }
  if (free.length) return `section${free.length !== 1 ? "s" : ""} ${free.join(", ")} ${free.length !== 1 ? "are" : "is"} free now`;
  // engine.left_out_clause: the Z sections, then the ones with no set time a "no" leaves out
  const z = all.filter(isZSection).map((s) => s.section);
  const tba = all.filter((s) => !isZSection(s) && !buildMayFill(s, placeTba)).map((s) => s.section);
  const notUsed = [...(z.length ? [`${andJoin(z)} ${z.length === 1 ? "is a Z section" : "are Z sections"}`] : []), ...(tba.length ? [`${tba.join(", ")} ${tba.length === 1 ? "has" : "have"} no set time`] : [])];
  const leftOut = notUsed.length ? ` (not used by this build: ${notUsed.join("; ")})` : "";
  const n = options.length;
  if (full.length === n) return `${FULL_REASON}: every section of ${course} is full — ${parts.join("; ")}${leftOut}`;
  if (full.length) return `${FULL_REASON} for this student in ${course} — ${parts.join("; ")}${leftOut}`;
  return `none of the ${n} section${n !== 1 ? "s" : ""} fit around this student's other courses — ${parts.join("; ")}${leftOut}`;
}

/** overrides._kept_reason: reconcileTakesOut and reconcileRequirements' rule for one row of the student, once their
 *  courses (`mine`), their own rows (`week`) and requirements with no course (`unmet`) are read: null when the row goes,
 *  else the words it keeps. Both paths keep true held-alternative rows with valid advice. A batch can also keep
 *  other rows under a course Review refuses (`trueStays`). */
function keptReason(
  ds: Dataset,
  assignments: readonly Assignment[],
  andrewId: string,
  owed: readonly Owed[],
  mine: ReadonlySet<string>,
  week: readonly Assignment[],
  unmet: readonly Unmet[],
  row: Unplaced,
  secs: Secs,
  placeTba: boolean,
  trueStays = false,
): string | null {
  const [, course, reason] = row;
  const [core, line] = splitLine(course, reason);
  const at = new Map(week.map((a) => [a[1], a[2]]));
  // round 7: what it says blocks the course is a section the student no longer holds (round 8: or the locked row a Build
  // page says it clashed with)
  const gone = () => namedBlockers(secs.keys(), core).some((k) => at.get(secs.get(k)!.course) !== k);
  if (!owed.some((r) => r.members.includes(course))) {
    // round 8 (J1): a row of a course no requirement of theirs owes is never taken out; once what it says is not true,
    // it says what the engine writes for that request now. Round 9: also once a section it calls free is not free for
    // them now
    if (gone() || heldClaim(week, course, core) === false || adviceRefused(ds, andrewId, at, course, core, secs) || freeNowFalse(ds, assignments, andrewId, course, core, placeTba)) {
      return requestReason(ds, assignments, andrewId, course, placeTba);
    }
    return withLine(ds, assignments, andrewId, course, mine, core, line, placeTba);
  }
  // round 9: like a gone blocker, a section it calls free that is not free for them now
  if (metOnly(owed, mine, course) || gone() || freeNowFalse(ds, assignments, andrewId, course, core, placeTba)) return null;
  // Keep a true explanation even when its course also belongs to an unmet requirement.
  const claim = heldClaim(week, course, core);
  if (claim !== null) {
    if (!claim || adviceRefused(ds, andrewId, at, course, core, secs)) return null;
    return withLine(ds, assignments, andrewId, course, mine, core, line, placeTba);
  }
  const words = unmetWords(core);
  if (words !== null) return unmet.some((r) => r.members.includes(course) && names(words, r)) ? reason : null;
  if (
    !trueStays &&
    unmet.some((r) => r.members.includes(course)) &&
    !core.startsWith(STOPPED_PREFIX) &&
    (exemptCourses(ds, andrewId).has(course) || takenAlternatives(ds, andrewId, course, mine).length > 0)
  )
    return null;
  return withLine(ds, assignments, andrewId, course, mine, core, line, placeTba);
}

/** overrides.reconcile_takes_out: whether reconcileRequirements takes a row of `andrewId` out once a hand change to
 *  them is saved: 1. it lists only requirements they hold a course of in `assignments` (rowForMetRequirement); 2. it
 *  names, as what blocks its course, a section they no longer hold (round 7: namedBlockers, the "blocked by" lists of
 *  a seat or clash row; rows about other students' sections or seat counts are not read); 3. it says they hold a
 *  section or course they do not hold now (heldClaim: a build's "already has an alternative" row once a change
 *  dropped that course or moved it), or that advises a hand action Review refuses now (its switch: switchRefused); otherwise 4
 *  and 5 never take it out; 4. it is a "requirement not met" row that is not true now (no requirement of theirs with
 *  no course is one it names, or what it says about the courses they take is not what is true now); 5. it is any
 *  other row of a requirement they have no course for, under a course Review refuses them now (exempt, or a second
 *  course of one requirement with a course they take), but not a row the time limit left (STOPPED_PREFIX: it offers no
 *  hand action). Every other row stays. Round 8 (review, 2026-11-23): a row of no requirement of theirs (an elective
 *  the office locked, a released lock of a course nobody owes) is never taken out; once its words are not true it says
 *  what the engine writes for that request now (requestReason), and a kept row's Build page sentence is read again on
 *  the week now. The save gate takes a row going out of a hand edit only when this says so (store.ts checkEdit). */
export function reconcileTakesOut(ds: Dataset, assignments: readonly Assignment[], andrewId: string, row: Unplaced, placeTba = true): boolean {
  if (row[0] !== andrewId || !ds.students.some((s) => s.andrewId === andrewId)) return false;
  const owed = owedOf(ds, andrewId);
  const week = assignments.filter((a) => a[0] === andrewId);
  const mine = new Set(week.map((a) => a[1]));
  return keptReason(ds, assignments, andrewId, owed, mine, week, unmetNow(ds, andrewId, owed, mine), row, sectionMap(ds), placeTba) === null;
}

/** overrides.reconcile_requirements: the unplaced rows once a hand change to `andrewId` is saved, the student read as
 *  Mark final reads them. 1. Every row of theirs reconcileTakesOut names goes, whatever wrote it (round 7: a row that
 *  names a section they no longer hold as what blocks its course; a held row under a course of a requirement with no
 *  course, or with advice Review refuses); round 8: a row of no requirement of theirs stays, rewritten once its words
 *  are not true (requestReason), and a kept row's Build page sentence is read again, each in its place. 2. Every requirement
 *  still with no course gets a "requirement not met" row naming it (unmetSavedReason), unless a row of theirs names it
 *  already or another row of theirs (not a "requirement not met" one) is under a course of it: under the first course
 *  of it with no row of the student that is no alternative to a course they hold, else the first with no row; none
 *  when every one has a row (each naming another requirement: those rows list it). Read fewest courses first (owedOf
 *  order on a tie), so a row added counts for the requirements read after it; the rows added go at the end, in owedOf
 *  order. Nothing is placed and no course is chosen; every other student's rows come back as they were, in their
 *  order. Round 9 (review, 2026-11-23): `placeTba`, the run's answer to the TBA question (missing reads as yes, as the move
 *  op reads it), so a row's words are read and rewritten with the sections the build may fill. src/lib/reconcile-parity.test.mjs
 *  runs both twins on the same cases. */
export function reconcileRequirements(ds: Dataset, assignments: readonly Assignment[], unplaced: readonly Unplaced[], andrewId: string, placeTba = true, dropped: ReadonlySet<string> = new Set()): Unplaced[] {
  if (!ds.students.some((s) => s.andrewId === andrewId)) return [...unplaced];
  const owed = owedOf(ds, andrewId);
  const week = assignments.filter((a) => a[0] === andrewId);
  const mine = new Set(week.map((a) => a[1]));
  const unmet = unmetNow(ds, andrewId, owed, mine);
  const secs = sectionMap(ds);
  const out: Unplaced[] = [];
  for (const u of unplaced) {
    const words = u[0] !== andrewId ? u[2] : keptReason(ds, assignments, andrewId, owed, mine, week, unmet, u, secs, placeTba);
    if (words !== null) out.push(words === u[2] ? u : [u[0], u[1], words]);
  }
  const rows = out.filter((u) => u[0] === andrewId);
  const added = new Map<number, Unplaced>();
  // fewest courses first, owedOf order on a tie (a stable sort): one row a course, so a requirement of one course is not
  // left without its row because one of several took that course first
  const order = unmet.map((_, i) => i).sort((a, b) => unmet[a].options.length - unmet[b].options.length);
  for (const i of order) {
    const r = unmet[i];
    if (dropped.has(requirementDropKey(andrewId, r.members))) continue;
    if (rows.some((u) => r.members.includes(u[1]) && (unmetWords(u[2]) === null || names(unmetWords(u[2])!, r)))) continue;
    const free = r.options.filter((c) => !rows.some((u) => u[1] === c));
    if (!free.length) continue;
    const row: Unplaced = [andrewId, free.find((c) => !r.taken.get(c)?.length) ?? free[0], unmetSavedReason(r.options, r.held)];
    added.set(i, row);
    rows.push(row);
  }
  return [...out, ...[...added.keys()].sort((a, b) => a - b).map((i) => added.get(i)!)];
}

/** overrides.batch_rows (round 9, review 2026-11-23): one student's rows once a batch changed their placements (an Ask
 *  plan, the check's suggestion, Review's room fix or swap with another student, Results' drop: assistant-plan.ts
 *  applyAssistantActions, which reads no row). 1. A row whose words are not true now goes, as reconcileRequirements
 *  takes it out (keptReason with `trueStays`): a row of requirements they now have a course of, one that names as what
 *  blocks its course a section they no longer hold or calls free a section that is not, one that says they hold what
 *  they do not, a held row whose switch Review refuses, a "requirement not met" row that is not true now. A row of a
 *  course no requirement of theirs owes is rewritten instead (requestReason), and a kept row's Build page sentence is
 *  read again, each in its place. A true row stays, also where the reconcile would put a requirement's own row in its
 *  place. 2. A requirement with no course that the batch's rows listed (a row under a course of it, as Mark final reads
 *  it) and that no row lists once those rows are out gets its own row (unmetSavedReason), as reconcileRequirements
 *  writes it. A requirement the batch leaves with no course and no row gets none: whether a batch should list it (an
 *  Ask drop may mean to drop a requirement) is QUESTIONS.md question 13. Nothing is placed and no course is chosen. */
function batchRows(ds: Dataset, assignments: readonly Assignment[], unplaced: readonly Unplaced[], andrewId: string, placeTba: boolean, confirmedDrops: ReadonlySet<string>): Unplaced[] {
  const owed = owedOf(ds, andrewId);
  const week = assignments.filter((a) => a[0] === andrewId);
  const mine = new Set(week.map((a) => a[1]));
  const unmet = unmetNow(ds, andrewId, owed, mine);
  const secs = sectionMap(ds);
  const out: Unplaced[] = [];
  for (const u of unplaced) {
    const words = u[0] !== andrewId ? u[2] : keptReason(ds, assignments, andrewId, owed, mine, week, unmet, u, secs, placeTba, true);
    if (words !== null) out.push(words === u[2] ? u : [u[0], u[1], words]);
  }
  const rows = out.filter((u) => u[0] === andrewId);
  const added = new Map<number, Unplaced>();
  const order = unmet.map((_, i) => i).sort((a, b) => unmet[a].options.length - unmet[b].options.length);
  for (const i of order) {
    const r = unmet[i];
    if (confirmedDrops.has(requirementDropKey(andrewId, r.members))) continue;
    if (rows.some((u) => r.members.includes(u[1]) && (unmetWords(u[2]) === null || names(unmetWords(u[2])!, r)))) continue;
    const free = r.options.filter((c) => !rows.some((u) => u[1] === c));
    if (!free.length) continue;
    const row: Unplaced = [andrewId, free.find((c) => !r.taken.get(c)?.length) ?? free[0], unmetSavedReason(r.options, r.held)];
    added.set(i, row);
    rows.push(row);
  }
  return [...out, ...[...added.keys()].sort((a, b) => a - b).map((i) => added.get(i)!)];
}

/** Translate confirmed course drops to exact requirement sets. Shared courses need a more specific decision. */
export function confirmedRequirementKeys(ds: Dataset, actions: ReadonlySet<string>, students: readonly string[]): string[] {
  const keys = new Set<string>();
  for (const student of new Set(students)) {
    const owed = owedOf(ds, student);
    for (const requirement of owed) {
      const key = requirementDropKey(student, requirement.members);
      if (requirement.options.some((course) => actions.has(pairOf(student, course)) &&
        owed.every((other) => !other.members.includes(course) || requirementDropKey(student, other.members) === key))) keys.add(key);
    }
  }
  return [...keys];
}

export function keepRequirementDrops(keys: readonly string[], restored: ReadonlySet<string>, removed: ReadonlySet<string> = new Set()): string[] {
  return keys.filter((key) => {
    const [student, courses] = JSON.parse(key) as [string, string[]];
    return !removed.has(student) && !courses.some((course) => restored.has(pairOf(student, course)));
  });
}

/** An undo restores a prior decision only if it actually reverted a row of that requirement. */
export function requirementDropsForRows(keys: readonly string[], rows: ReadonlySet<string>): string[] {
  return keys.filter((key) => {
    const [student, courses] = JSON.parse(key) as [string, string[]];
    return courses.some((course) => rows.has(pairOf(student, course)));
  });
}

/** Keep rows shared with active requirements, but drop obsolete rows for requirements staff removed. */
export function withoutDroppedRequirementRows(ds: Dataset, rows: Unplaced[], student: string, dropped: ReadonlySet<string>): Unplaced[] {
  if (!dropped.size) return rows;
  const owed = owedOf(ds, student);
  const requirements = owed.filter((r) => dropped.has(requirementDropKey(student, r.members)));
  if (!requirements.length) return rows;
  return rows.filter(([aid, course, reason]) => {
    if (aid !== student) return true;
    const holders = owed.filter((r) => r.members.includes(course));
    if (holders.length && holders.every((r) => requirements.includes(r))) return false;
    const words = unmetWords(reason);
    if (words === null) return true;
    return !requirements.some(({ members, options }) => members.includes(course) &&
      words.startsWith(`${UNMET_MARK} this student still needs ${options.join(" or ")}${UNMET_SAVED_END}`));
  });
}

/** overrides.reconcile_batch (round 9, review 2026-11-23): the unplaced rows of a saved batch, `unplaced` being what
 *  applyAssistantActions left: batchRows for each student whose placements the batch changed (`before` to `after`: a
 *  section or a lock), in dataset order. Every other student's rows stay as they are. The batch path of the versions
 *  route reads it (store.ts createVersion), and the check's score the Python twin (check._apply), so the score measures
 *  the rows the save keeps. `placeTba`: the run's TBA answer, as the move op reads it. */
export function reconcileBatch(
  ds: Dataset, before: readonly Assignment[], after: readonly Assignment[], unplaced: readonly Unplaced[],
  placeTba = true, confirmedDrops: ReadonlySet<string> = new Set(), touchedStudents: readonly string[] = [],
): Unplaced[] {
  const key = (a: Assignment) => pairOf(a[0], a[1]);
  const was = new Map(before.map((a) => [key(a), `${a[2]}|${a[3]}`]));
  const now = new Map(after.map((a) => [key(a), `${a[2]}|${a[3]}`]));
  const changed = new Set(touchedStudents);
  for (const a of before) if (now.get(key(a)) !== was.get(key(a))) changed.add(a[0]);
  for (const a of after) if (was.get(key(a)) !== now.get(key(a))) changed.add(a[0]);
  let out = [...unplaced];
  for (const s of ds.students) {
    if (!changed.has(s.andrewId)) continue;
    out = batchRows(ds, after, withoutDroppedRequirementRows(ds, out, s.andrewId, confirmedDrops), s.andrewId, placeTba, confirmedDrops);
  }
  return out;
}

/** "95-703 A → B" / "90-707 A → 90-711 B" / "— → 95-703 A" for lists and the audit log. */
export function describeChange(c: { course: string; from: string | null; toCourse?: string | null; to: string }): string {
  const toCourse = c.toCourse || c.to.split(" ")[0];
  const letter = (k: string) => k.split(" ").slice(1).join(" ") || k;
  if (toCourse !== c.course) return `${c.course} ${c.from ? letter(c.from) : "—"} → ${c.to}`;
  return `${c.course} ${c.from ? letter(c.from) : "—"} → ${letter(c.to)}`;
}
