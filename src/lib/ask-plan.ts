// Ask's plan (the chatbot behind the round button): one request, typed or in free words, becomes ONE plan of concrete
// changes that the person applies with one click as one version (and undoes with one). Pure: node:test runs it.
//
// How a request gets here: the strict parsers first (parseChangeCommand for one student, parseGroupCommand for
// "every MISM student in 95-703 A"), then the model (assistant-ask.ts), which answers with the same intents. Either
// way the intents are expanded HERE against the real schedule: the model never lists Andrew IDs, and nothing it says
// is trusted (an intent that names something the term doesn't have is skipped with the reason, never invented).
// Every row re-checks seats and the student's week on a working copy that already holds the rows before it, so a
// group move stops at the section's max instead of quietly going over. Drops and placements over the max are allowed
// only when asked for in so many words, and come back red.
import { createHash } from "node:crypto";
import { z } from "zod";
import { nameForms, normalize } from "./advisor-ask";
import { ANY_CHANGE_WORD_RE, personAskBack, resolvePeople, whoOf, type Destination } from "./ask-resolve";
import { changeTargets, checkChangeRequest } from "./advisor-scope";
import { cutWhole } from "./choices";
import { idListOf, notInSection, openSectionsFor, parseChangeCommand, parseIdList, resolveCommandStudent, resolveStudent, type ChangeCommand } from "./ask-auto";
import { isZSection } from "./section-kind";
import type { AssistantAction } from "./assistant-plan";
import { exemptCourses, hardConflicts } from "./final-check";
import { exemptMessage, heldAlternative, roomPushes, secondAlternativeMessage } from "./validator";
import { type OverMaxSection, hasSeat, seatSide, seatText, sectionGroupLoads, sharedSuffix } from "./over-max";
import type { Assignment, Dataset, Student, TermStatus, Unplaced } from "./types";

// ---------- intents ----------

/** Which students a group intent means: everyone with `course` in their plan, narrowed by program, by the section
 *  they are in, or to those still unplaced in it / with a time conflict in it. Round 2 (2026-10-31): less the programs
 *  and students the request leaves out ("everyone in 95-703 A except the BIDA students"). */
export interface AskSelector {
  program?: string;
  course: string;
  section?: string;
  flag?: "unplaced" | "conflict";
  exceptPrograms?: string[];
  exceptIds?: string[];
}

/** Round 2 (2026-10-31): where a change sends a student, said outright instead of a null that meant two things. A
 *  move, placement or group move to BEST_FEASIBLE goes to the best open section that fits (the server picks); a course
 *  added back with LEAVE_UNSCHEDULED gets no section yet. Intents stored before then carry null for both, and still
 *  read so (destinationOf). */
export const BEST_FEASIBLE = "best_feasible";
export const LEAVE_UNSCHEDULED = "leave_unscheduled";

export type AskIntent =
  /** `from` (round 8.2): the section the request says the student is in ("move … from 90-713 A to …"), only when its
   *  letter was typed; a student who is not in it is skipped with where they are. Older stored intents have none. */
  | { kind: "move"; andrewId: string; course: string; to: string | null; from?: string }
  | { kind: "place"; andrewId: string; course: string; to: string | null }
  /** A course switch: `to` is a section of an alternative course the engine allows ("course A or course B"). */
  | { kind: "switch"; andrewId: string; course: string; to: string }
  | { kind: "move_group"; select: AskSelector; to: string | null }
  | { kind: "drop_requirement"; course: string; andrewId?: string; program?: string }
  /** `course` is the course the student holds; `to` a section of it (a section of another course is refused with
   *  overMaxOneCourse: going over the max is a move within one course). `from` (round 8.2 fix, review finding 2): the
   *  typed source section, checked as a move's is. */
  | { kind: "override_capacity"; andrewId: string; course: string; to: string; from?: string }
  /** `course` (round 2): only the clashes that involve it, fixed by moving the student within it. */
  | { kind: "fix_conflicts"; andrewId?: string; program?: string; course?: string }
  /** Round 8 (QA A10): put a course back into a student's plan after a drop; with a section, placed there and locked,
   *  else as an unplaced row that needs a section. */
  | { kind: "add_requirement"; andrewId: string; course: string; to?: string | null };

export const ASK_INTENTS_MAX = 50;
/** An ID list longer than one plan can record (QA round 8 review): split it, rather than a plan that can't be applied. */
export const idListTooLong = (n: number) => `That list has ${n} students; one request takes at most ${ASK_INTENTS_MAX}. Split it into smaller lists and ask once for each.`;
/** More students than this in one plan is a mistake, not a request: the person narrows it. */
export const ASK_PLAN_MAX_ROWS = 400;

const id = z.string().trim().min(1).max(64);
const course = z.string().trim().regex(/^\d{2}-\d{3}$/);
const section = z.string().trim().regex(/^\d{2}-\d{3} [A-Za-z]\d{0,2}$/);
const program = z.string().trim().min(1).max(40);
const selector = z.object({
  program: program.optional(),
  course,
  section: section.optional(),
  flag: z.enum(["unplaced", "conflict"]).optional(),
  exceptPrograms: z.array(program).min(1).max(20).optional(),
  exceptIds: z.array(id).min(1).max(ASK_INTENTS_MAX).optional(),
});
/** A move's destination: a section, or BEST_FEASIBLE; null (stored before round 2) reads as BEST_FEASIBLE. */
const moveTo = z.union([section, z.literal(BEST_FEASIBLE)]).nullable();
export const askIntentSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("move"), andrewId: id, course, to: moveTo, from: section.optional() }),
  z.object({ kind: z.literal("place"), andrewId: id, course, to: moveTo }),
  z.object({ kind: z.literal("switch"), andrewId: id, course, to: section }),
  z.object({ kind: z.literal("move_group"), select: selector, to: moveTo }),
  z.object({ kind: z.literal("drop_requirement"), course, andrewId: id.optional(), program: program.optional() }),
  z.object({ kind: z.literal("override_capacity"), andrewId: id, course, to: section, from: section.optional() }),
  z.object({ kind: z.literal("fix_conflicts"), andrewId: id.optional(), program: program.optional(), course: course.optional() }),
  // a section, or LEAVE_UNSCHEDULED; null or no `to` (stored before round 2) reads as LEAVE_UNSCHEDULED
  z.object({ kind: z.literal("add_requirement"), andrewId: id, course, to: z.union([section, z.literal(LEAVE_UNSCHEDULED)]).nullable().optional() }),
]);

/** Where an intent sends its students (round 2), whichever way it was stored. */
export function destinationOf(it: AskIntent): Destination {
  if (it.kind === "add_requirement") return it.to && it.to !== LEAVE_UNSCHEDULED ? { kind: "section", key: it.to } : { kind: "leave_unscheduled" };
  if (it.kind === "move" || it.kind === "place" || it.kind === "move_group") return it.to && it.to !== BEST_FEASIBLE ? { kind: "section", key: it.to } : { kind: "best_feasible" };
  return "to" in it && it.to ? { kind: "section", key: it.to } : { kind: "best_feasible" };
}
/** The section an intent names, or null for the best one that fits / no section. */
const sectionTo = (it: AskIntent): string | null => {
  const d = destinationOf(it);
  return d.kind === "section" ? d.key : null;
};
export const askIntentsSchema = z.array(askIntentSchema).max(ASK_INTENTS_MAX);

/** The model's (or a follow-up's) intents, or null when they aren't in the shape above. */
export function parseAskIntents(raw: unknown): AskIntent[] | null {
  const r = askIntentsSchema.safeParse(raw);
  return r.success ? (r.data as AskIntent[]) : null;
}

/** The request as the version keeps it (round 8): the sentence as typed, cut to fit the reason field. */
export const ASK_RECORD_REQUEST_MAX = 300;
/** A plan's id as expandAskIntents makes it: 16 hex characters of the hash. */
const planIdSchema = z.string().regex(/^[0-9a-f]{16}$/);

/**
 * Round 8: the plan an Apply says it applied (`via: "ask"`, `plan`), as the version stores it so the change can be
 * undone later and "What Ask did" can show the request. Null when the shape is wrong: the id, the request (cut to
 * ASK_RECORD_REQUEST_MAX) and the intents (parseAskIntents, bounded) must all be there.
 */
export function parseAskPlanRecord(raw: unknown): { id: string; request: string; intents: AskIntent[] } | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as { id?: unknown; request?: unknown; intents?: unknown };
  const id = planIdSchema.safeParse(p.id);
  if (!id.success || typeof p.request !== "string") return null;
  const intents = parseAskIntents(p.intents);
  if (!intents) return null;
  // round 8: cut before a character, never inside an emoji (a cut by UTF-16 unit kept half of one, stored as U+FFFD)
  return { id: id.data, request: cutWhole(p.request.trim().replace(/\s+/g, " "), ASK_RECORD_REQUEST_MAX), intents };
}

// ---------- the plan ----------

export interface Seats {
  key: string;
  before: number;
  after: number;
  capacity: number;
  /** Issue #114: set when the numbers are the room's pool (the section shares its room and time and the pool is
   *  the tighter side), naming the sections counted with it. */
  sharedWith?: string[];
}

export interface AskPlanRow {
  /** Stable within a plan: the person unticks rows by it. */
  id: string;
  /** "add" (round 8): a course put back into a student's plan after a drop, placed and locked when a section is named,
   *  else as an unplaced row that needs a section. */
  kind: "move" | "place" | "switch" | "drop" | "override" | "add";
  student: string;
  name: string | null;
  program: string;
  course: string;
  from: string | null;
  to: string | null;
  seatsFrom: Seats | null;
  seatsTo: Seats | null;
  /** "no conflict", "drops the requirement", "over the max (4 / 3)". */
  note: string;
  /** A drop or a placement over the max: shown red, and the plan's summary counts it. */
  red: boolean;
  /** Apply must say it means to go over the section's max (the version write refuses otherwise). */
  overCapacity: boolean;
  /** The batch actions this row becomes (two for a switch: drop the course, place the alternative). */
  actions: AssistantAction[];
  citations: string[];
  /** Round 2: the two sections whose clash this row fixes (fix_conflicts), so the plan check reads it as about both. */
  clash?: [string, string];
}

export interface AskSkipped {
  student: string;
  course: string;
  reason: string;
}

export interface AskPlan {
  /** A short hash of the base version and the actions: Apply sends it back, so a plan is never applied twice. */
  id: string;
  baseVersionId: string;
  /** Round 8: the number of that version, so a card whose version the schedule has left can say which it was made for. */
  baseVersionNumber?: number;
  rows: AskPlanRow[];
  skipped: AskSkipped[];
  summary: string;
  /** The intents this plan came from: a follow-up sends them back so "only the MISM ones" can refine them. */
  intents: AskIntent[];
  /** What Ask changed in the model's reading before planning (2026-10-30; either model's since 2026-11-09, assistant-ask.ts
   *  repairAskIntents), one sentence each; the card shows them, so a widened selection is never silent. */
  notes?: string[];
}

/**
 * A typed change whose "who" the term doesn't know ("move Nobody Here to 95-703 C") went to a model, which may map a
 * nickname to a student (round 8, QA A4). 2026-10-30 (app-level scoring): its intents stand only when each is about one
 * student in scope; a group or program intent (move_group, a program's or everyone's drop / fix) or an ID outside scope
 * means the model widened or invented the "who", and the route answers notInRun. Since 2026-11-20 only the browser
 * model reads an unknown "who": a hosted call never gets one (the privacy layer, ask-privacy.ts; route.ts answers first).
 */
export function unknownWhoRefuses(intents: readonly AskIntent[], scope: readonly { andrewId: string }[]): boolean {
  const ids = new Set(scope.map((s) => s.andrewId.toLowerCase()));
  return intents.some((it) => {
    const who = "andrewId" in it ? it.andrewId : undefined;
    if (it.kind === "move_group" || !who) return true;
    if ("program" in it && it.program) return true;
    return !ids.has(who.toLowerCase());
  });
}

/**
 * The model's reading of a typed change's unknown "who" (2026-10-30, held-out: "move Jordan Smith to 95-703 B" became a
 * plan for x00000406): it stands only when the shared reader (ask-resolve.ts whoOf) finds exactly one student for the
 * "who" ("Mateo Rossi, he placed out of it" is Mateo Rossi; round 2) and every intent is that student's. A typed word
 * several students share ("Patel") is ambiguous. True when the reading is refused, and the route then answers
 * NOT_IN_TERM for that "who". The route applies it to the backup's reading. The hosted nickname reading (round 8, QA
 * A4: "Bob" for Robert) ended on 2026-11-20 by the owner's privacy design of 2026-11-19 late: a name the term does not
 * hold is never sent to a hosted model, so Ask answers that the student is not in this run.
 */
export function modelWhoGuess(intents: readonly AskIntent[], who: string, scope: readonly { andrewId: string; name?: string | null }[]): boolean {
  const r = whoOf(who, scope);
  if (r.kind !== "unique") return true;
  const id = r.value.andrewId.toLowerCase();
  return intents.some((it) => !("andrewId" in it) || it.andrewId?.toLowerCase() !== id);
}

/**
 * A name several students share, typed where a person goes in a change ("move Patel to …", "put patel in …",
 * "Patel needs …", "Patel's …"), or a full name two students share, when the request types no Andrew ID: the sentence
 * asking which one, never a guess by either model (2026-10-30). Round 2: only the people part of the request reader's
 * ask-back (ask-resolve.ts askBackOf, which the route uses), for callers that have no catalog; a typo of one student's
 * name ("Shevchenk") is asked about too.
 */
export function ambiguousName(request: string, students: readonly { andrewId: string; name?: string | null; program?: string }[]): string | null {
  const ids = new Set(students.map((s) => s.andrewId.toLowerCase()));
  if (words(request).some((w) => ids.has(w))) return null;
  return personAskBack(resolvePeople(request, students));
}


interface Working {
  assignments: Assignment[];
  unplaced: Unplaced[];
}

const keyOf = (s: { course: string; section: string }) => `${s.course} ${s.section}`;
/** The unplaced row's reason when Ask puts a course back without a section (round 8, QA A10). */
export const ADDED_FROM_ASK = "added from Ask";

/** Seats before → after on the side that binds (issue #114: the section's own max, or its room's pool). */
function seats(loads: Map<string, OverMaxSection>, key: string, delta: number): Seats {
  const g = loads.get(key);
  if (!g) return { key, before: 0, after: delta, capacity: 0 };
  const side = seatSide(g);
  return { key, before: side.load, after: side.load + delta, capacity: side.capacity, ...(side.sharedWith.length ? { sharedWith: side.sharedWith } : {}) };
}
/** "95-703 B 3 / 3" for a citation. */
const seatsCitation = (loads: Map<string, OverMaxSection>, key: string): string => {
  const x = seats(loads, key, 0);
  return `${key} ${x.before}${x.capacity ? ` / ${x.capacity}` : ""}`;
};

/** Everyone with `course` in their plan (placed or still unplaced), by program when given. */
function studentsWithCourse(ds: Dataset, w: Working, courseCode: string, programName?: string): Student[] {
  const inPlan = new Set([...w.assignments, ...w.unplaced].filter((r) => r[1] === courseCode).map((r) => r[0]));
  return ds.students.filter((s) => inPlan.has(s.andrewId) && (!programName || s.program.toLowerCase() === programName.toLowerCase()));
}

function selectStudents(ds: Dataset, w: Working, sel: AskSelector): Student[] {
  let students = studentsWithCourse(ds, w, sel.course, sel.program);
  // round 2: the programs and students the request leaves out
  const outPrograms = new Set((sel.exceptPrograms ?? []).map((p) => p.toLowerCase()));
  const outIds = new Set((sel.exceptIds ?? []).map((x) => x.toLowerCase()));
  if (outPrograms.size || outIds.size) students = students.filter((s) => !outPrograms.has(s.program.toLowerCase()) && !outIds.has(s.andrewId.toLowerCase()));
  if (sel.section) {
    const inSection = new Set(w.assignments.filter((a) => a[1] === sel.course && a[2] === sel.section).map((a) => a[0]));
    students = students.filter((s) => inSection.has(s.andrewId));
  }
  if (sel.flag === "unplaced") {
    const open = new Set(w.unplaced.filter((u) => u[1] === sel.course).map((u) => u[0]));
    students = students.filter((s) => open.has(s.andrewId));
  }
  if (sel.flag === "conflict") {
    const clashing = new Set(
      hardConflicts(ds, w.assignments)
        .filter(([, a, b]) => a.startsWith(`${sel.course} `) || b.startsWith(`${sel.course} `))
        .map(([aid]) => aid),
    );
    students = students.filter((s) => clashing.has(s.andrewId));
  }
  return students;
}

/** The program name as the term spells it, or null. */
export function programNamed(ds: Dataset, name: string | undefined): string | null | undefined {
  if (name === undefined) return undefined;
  const hit = [...new Set([...ds.programs.map((p) => p.name), ...ds.students.map((s) => s.program)])].find((p) => p.toLowerCase() === name.trim().toLowerCase());
  return hit ?? null;
}

function mutate(w: Working, row: AskPlanRow): void {
  const drop = (aid: string, c: string) => {
    w.assignments = w.assignments.filter((a) => !(a[0] === aid && a[1] === c));
    w.unplaced = w.unplaced.filter((u) => !(u[0] === aid && u[1] === c));
  };
  if (row.kind === "drop") return drop(row.student, row.course);
  if (row.kind === "add") {
    if (row.to) w.assignments.push([row.student, row.course, row.to, true]);
    else w.unplaced.push([row.student, row.course, ADDED_FROM_ASK]);
    return;
  }
  if (row.kind === "switch") {
    drop(row.student, row.course);
    w.assignments.push([row.student, row.to!.split(" ")[0], row.to!, true]);
    return;
  }
  const i = w.assignments.findIndex((a) => a[0] === row.student && a[1] === row.course);
  if (i >= 0) w.assignments[i] = [row.student, row.course, row.to!, true];
  else w.assignments.push([row.student, row.course, row.to!, true]);
  w.unplaced = w.unplaced.filter((u) => !(u[0] === row.student && u[1] === row.course));
}

/**
 * Expand intents into a plan against the schedule on screen. `scope` is who the caller may change (the whole term for
 * staff). Rows are checked in order on a working copy, so the second student into a section with one seat is skipped
 * as "full", not placed over the max.
 */
export function expandAskIntents(
  intents: AskIntent[],
  ds: Dataset,
  assignments: readonly Assignment[],
  unplaced: readonly Unplaced[],
  scope: readonly Student[],
  baseVersionId: string,
): AskPlan {
  const w: Working = { assignments: assignments.map((a) => [...a] as Assignment), unplaced: unplaced.map((u) => [...u] as Unplaced) };
  const rows: AskPlanRow[] = [];
  const skipped: AskSkipped[] = [];
  const inScope = new Map(scope.map((s) => [s.andrewId, s]));
  const seen = new Set<string>();

  const push = (row: AskPlanRow) => {
    if (seen.has(row.id)) return;
    seen.add(row.id);
    rows.push(row);
    mutate(w, row);
  };
  const skip = (student: string, courseCode: string, reason: string) => {
    if (!skipped.some((s) => s.student === student && s.course === courseCode && s.reason === reason)) skipped.push({ student, course: courseCode, reason });
  };
  const student = (aid: string): Student | null => inScope.get(aid) ?? null;

  /** One checked move / place / switch for one student; `to` null = the best open section of the course. */
  const change = (st: Student, courseCode: string, to: string | null, wanted: "move" | "place" | "switch") => {
    if (rows.length >= ASK_PLAN_MAX_ROWS) return skip(st.andrewId, courseCode, `more than ${ASK_PLAN_MAX_ROWS} changes in one plan; narrow the request`);
    let target = to;
    if (target === null) {
      const { fits, blocked, current } = openSectionsFor(ds, w.assignments, st.andrewId, courseCode);
      if (![...w.assignments, ...w.unplaced].some((r) => r[0] === st.andrewId && r[1] === courseCode)) return skip(st.andrewId, courseCode, `${courseCode} is not in ${st.andrewId}'s plan this term`);
      if (!fits.length) {
        const why = blocked.map((t) => (t.verdict === "full" ? `${t.key} is full (${seatText(t)})` : `${t.key} clashes with ${t.conflictsWith.join(", ")}`));
        return skip(st.andrewId, courseCode, why.length ? `no ${current ? "other " : ""}section fits: ${why.slice(0, 4).join("; ")}${why.length > 4 ? ` and ${why.length - 4} more` : ""}` : `${courseCode} has no ${current ? "other " : ""}section this term`);
      }
      target = fits[0].key;
    }
    const c = checkChangeRequest(ds, w.assignments, w.unplaced, { student: st.andrewId, course: courseCode, to: target });
    if (!c.ok) return skip(st.andrewId, courseCode, c.reason);
    const loads = sectionGroupLoads(ds.sections, w.assignments);
    const kind: AskPlanRow["kind"] = c.kind === "switch" ? "switch" : c.from ? "move" : "place";
    void wanted;
    const actions: AssistantAction[] =
      kind === "switch"
        ? [
            { kind: "drop", andrewId: st.andrewId, course: courseCode },
            { kind: "place", andrewId: st.andrewId, course: c.toCourse, to: target },
          ]
        : kind === "move"
          ? [{ kind: "move", andrewId: st.andrewId, course: courseCode, to: target }]
          : [{ kind: "place", andrewId: st.andrewId, course: courseCode, to: target }];
    push({
      id: `${st.andrewId}·${courseCode}·${target}`,
      kind,
      student: st.andrewId,
      name: st.name ?? null,
      program: st.program,
      course: courseCode,
      from: c.from,
      to: target,
      seatsFrom: c.from ? seats(loads, c.from, -1) : null,
      seatsTo: seats(loads, target, +1),
      note: kind === "switch" ? `switches to ${c.toCourse} · no conflict` : "no conflict",
      red: false,
      overCapacity: false,
      actions,
      citations: [
        c.from ? `${st.andrewId} · ${c.from}` : `${st.andrewId} · ${courseCode} unplaced`,
        ...(c.from ? [seatsCitation(loads, c.from)] : []),
        `${target} ${c.load}${c.capacity ? ` / ${c.capacity}` : ""}`,
      ],
    });
  };

  for (const it of intents) {
    if (it.kind === "move" || it.kind === "place") {
      const st = student(it.andrewId);
      if (!st) {
        skip(it.andrewId, it.course, `${it.andrewId} isn't in this term`);
        continue;
      }
      // round 8.2: "from 90-713 A" is checked on the working copy; a student elsewhere is skipped with where they are
      const away = it.kind === "move" && it.from ? notInSection(w.assignments, w.unplaced, st.andrewId, it.course, it.from) : null;
      if (away) {
        skip(st.andrewId, it.course, away);
        continue;
      }
      change(st, it.course, sectionTo(it), it.kind);
    } else if (it.kind === "switch") {
      const st = student(it.andrewId);
      if (!st) {
        skip(it.andrewId, it.course, `${it.andrewId} isn't in this term`);
        continue;
      }
      change(st, it.course, it.to, "switch");
    } else if (it.kind === "move_group") {
      const programName = programNamed(ds, it.select.program);
      if (programName === null) {
        skip("", it.select.course, `${it.select.program} isn't a program this term`);
        continue;
      }
      const sel = { ...it.select, program: programName ?? undefined };
      const picked = selectStudents(ds, w, sel).filter((s) => inScope.has(s.andrewId));
      if (!picked.length) {
        skip("", it.select.course, `nobody matches: ${describeSelector(sel)}`);
        continue;
      }
      if (picked.length > ASK_PLAN_MAX_ROWS) {
        skip("", it.select.course, `${picked.length} students match ${describeSelector(sel)}; narrow it to a program or a section`);
        continue;
      }
      const to = sectionTo(it);
      for (const st of picked) {
        if (to && w.assignments.some((a) => a[0] === st.andrewId && a[1] === sel.course && a[2] === to)) continue; // already there
        change(st, sel.course, to, "move");
      }
    } else if (it.kind === "drop_requirement") {
      const programName = programNamed(ds, it.program);
      if (programName === null) {
        skip("", it.course, `${it.program} isn't a program this term`);
        continue;
      }
      const picked = it.andrewId
        ? [student(it.andrewId)].filter((s): s is Student => !!s)
        : studentsWithCourse(ds, w, it.course, programName ?? undefined).filter((s) => inScope.has(s.andrewId));
      if (it.andrewId && !picked.length) {
        skip(it.andrewId, it.course, `${it.andrewId} isn't in this term`);
        continue;
      }
      if (!picked.length) {
        skip("", it.course, `nobody ${programName ? `in ${programName} ` : ""}has ${it.course} in their plan`);
        continue;
      }
      for (const st of picked) {
        if (rows.length >= ASK_PLAN_MAX_ROWS) {
          skip(st.andrewId, it.course, `more than ${ASK_PLAN_MAX_ROWS} changes in one plan; narrow the request`);
          continue;
        }
        const from = w.assignments.find((a) => a[0] === st.andrewId && a[1] === it.course)?.[2] ?? null;
        const inPlan = from !== null || w.unplaced.some((u) => u[0] === st.andrewId && u[1] === it.course);
        if (!inPlan) {
          skip(st.andrewId, it.course, `${it.course} is not in ${st.andrewId}'s plan this term`);
          continue;
        }
        const loads = sectionGroupLoads(ds.sections, w.assignments);
        push({
          id: `${st.andrewId}·${it.course}·drop`,
          kind: "drop",
          student: st.andrewId,
          name: st.name ?? null,
          program: st.program,
          course: it.course,
          from,
          to: null,
          seatsFrom: from ? seats(loads, from, -1) : null,
          seatsTo: null,
          note: from ? "drops the requirement and frees the seat" : "drops the requirement (was unplaced)",
          red: true,
          overCapacity: false,
          actions: [{ kind: "drop", andrewId: st.andrewId, course: it.course }],
          citations: [from ? `${st.andrewId} · ${from}` : `${st.andrewId} · ${it.course} unplaced`],
        });
      }
    } else if (it.kind === "override_capacity") {
      const st = student(it.andrewId);
      if (!st) {
        skip(it.andrewId, it.course, `${it.andrewId} isn't in this term`);
        continue;
      }
      if (rows.length >= ASK_PLAN_MAX_ROWS) {
        skip(st.andrewId, it.course, `more than ${ASK_PLAN_MAX_ROWS} changes in one plan; narrow the request`);
        continue;
      }
      // round 8.2 fix (review finding 2): over the max only within one course (the route answers a typed one before
      // this; a model's or a follow-up's gets the same words here)
      const across = overMaxAcrossCourses(it);
      if (across) {
        skip(st.andrewId, it.course, across);
        continue;
      }
      // the capacity check is what this intent sets aside; the week (time conflicts) still holds
      if (![...w.assignments, ...w.unplaced].some((r) => r[0] === st.andrewId && r[1] === it.course)) {
        skip(st.andrewId, it.course, `${it.course} is not in ${st.andrewId}'s plan this term`);
        continue;
      }
      // round 8.2 fix: the typed source is checked on the working copy, as a move's is
      const away = it.from ? notInSection(w.assignments, w.unplaced, st.andrewId, it.course, it.from) : null;
      if (away) {
        skip(st.andrewId, it.course, away);
        continue;
      }
      const { current, targets } = changeTargets(ds, w.assignments, st.andrewId, it.course);
      const t = targets.find((x) => x.key === it.to && x.course === it.course);
      if (!t) {
        skip(st.andrewId, it.course, `${it.to} is not a section of ${it.course}`);
        continue;
      }
      if (t.verdict === "current") {
        skip(st.andrewId, it.course, `${st.andrewId} is already in ${it.to}`);
        continue;
      }
      if (t.verdict === "conflict") {
        skip(st.andrewId, it.course, `${it.to} clashes with ${t.conflictsWith.join(", ")} in this student's week`);
        continue;
      }
      const loads = sectionGroupLoads(ds.sections, w.assignments);
      // 2026-11-20: "even if it's full" into a room with no seat left is offered too, with the room and its numbers on
      // the row. Apply then meets the server's own question about that room (code over_room with `pushed`), so
      // nothing is saved past a room that the person was not asked about. The rule is the save gate's (roomPushes:
      // the rows after this one against the rows before it). A plain move still stops at a full section.
      const withRow: Assignment[] = [...w.assignments.filter((a) => !(a[0] === st.andrewId && a[1] === it.course)), [st.andrewId, it.course, it.to, true]];
      const pushes = roomPushes(loads, sectionGroupLoads(ds.sections, withRow), ds.sections);
      const room = pushes.find((r) => r.members.includes(it.to)) ?? pushes[0];
      const over = !!room || !hasSeat(t); // issue #114: the own max or the room's pool (the side that binds is what the note prints)
      const side = seatSide(t);
      push({
        id: `${st.andrewId}·${it.course}·${it.to}`,
        kind: over ? "override" : current ? "move" : "place",
        student: st.andrewId,
        name: st.name ?? null,
        program: st.program,
        course: it.course,
        from: current,
        to: it.to,
        seatsFrom: current ? seats(loads, current, -1) : null,
        seatsTo: seats(loads, it.to, +1),
        note: room
          ? `${it.to} would be past its room's seats with this student (${room.load} / ${room.seats} seats in ${room.room}). Apply will ask you first.`
          : over
            ? `over the max (${side.load + 1} / ${side.capacity}${sharedSuffix(side.sharedWith)}) · no conflict`
            : "has a seat · no conflict",
        red: over,
        overCapacity: over,
        actions: [over ? { kind: "override", andrewId: st.andrewId, course: it.course, to: it.to } : current ? { kind: "move", andrewId: st.andrewId, course: it.course, to: it.to } : { kind: "place", andrewId: st.andrewId, course: it.course, to: it.to }],
        citations: [current ? `${st.andrewId} · ${current}` : `${st.andrewId} · ${it.course} unplaced`, seatsCitation(loads, it.to)],
      });
    } else if (it.kind === "fix_conflicts") {
      const programName = programNamed(ds, it.program);
      if (programName === null) {
        skip("", "", `${it.program} isn't a program this term`);
        continue;
      }
      const who = it.andrewId ? [student(it.andrewId)].filter((s): s is Student => !!s) : scope.filter((s) => !programName || s.program === programName);
      if (it.andrewId && !who.length) {
        skip(it.andrewId, "", `${it.andrewId} isn't in this term`);
        continue;
      }
      const ids = new Set(who.map((s) => s.andrewId));
      // round 2 (2026-10-31; policy): "clashes involving 90-718" fixes only the clashes one of whose sections is of
      // 90-718, and moves only the 90-718 section of each; when none fits, the clash is skipped with the reason, never
      // fixed by moving the student's other course (heldout2 #327, "move them" out of their econ section moved 94-842)
      const courseOfKey = (key: string) => ds.sections.find((s) => keyOf(s) === key)?.course;
      const clashes = hardConflicts(ds, w.assignments).filter(([aid, a, b]) => ids.has(aid) && (!it.course || courseOfKey(a) === it.course || courseOfKey(b) === it.course));
      if (!clashes.length) {
        const where = `${it.course ? ` involving ${it.course}` : ""}${programName ? ` in ${programName}` : ""}`;
        skip(it.andrewId ?? "", it.course ?? "", it.andrewId ? `${it.andrewId} has no time conflict${it.course ? ` involving ${it.course}` : ""} in this schedule` : `no time conflicts${where} in this schedule`);
        continue;
      }
      for (const [aid, a, b] of clashes) {
        const st = student(aid);
        if (!st) continue;
        if (!hardConflicts(ds, w.assignments.filter((x) => x[0] === aid)).some(([, x, y]) => (x === a && y === b) || (x === b && y === a))) continue; // fixed by an earlier row
        let done = false;
        for (const key of it.course ? [a, b].filter((k) => courseOfKey(k) === it.course) : [a, b]) {
          const courseCode = courseOfKey(key);
          if (!courseCode) continue;
          const ok = changeTargets(ds, w.assignments, aid, courseCode).targets.find((t) => t.verdict === "ok" && !isZSection(t)); // Ask's own pick is never a Z section
          if (!ok) continue;
          const before = rows.length;
          change(st, courseCode, ok.key, "move");
          if (rows.length > before) {
            const row = rows[rows.length - 1];
            row.note = `fixes the clash between ${a} and ${b}`;
            // the clash the row fixes: a row about either of its courses is about the course the request names
            row.clash = [a, b];
            done = true;
            break;
          }
        }
        if (!done) skip(aid, it.course ?? "", it.course ? `${a} and ${b} meet at the same time, and no other section of ${it.course} fits without another clash or a full section` : `${a} and ${b} meet at the same time, and no section of either fits without another clash or a full section`);
      }
    } else if (it.kind === "add_requirement") {
      const st = student(it.andrewId);
      if (!st) {
        skip(it.andrewId, it.course, `${it.andrewId} isn't in this term`);
        continue;
      }
      if (rows.length >= ASK_PLAN_MAX_ROWS) {
        skip(st.andrewId, it.course, `more than ${ASK_PLAN_MAX_ROWS} changes in one plan; narrow the request`);
        continue;
      }
      // a course the term knows: one with sections, or a program's core course (it may have no sections this term)
      if (!ds.sections.some((s) => s.course === it.course) && !ds.programs.some((p) => p.coreCourses.includes(it.course))) {
        skip(st.andrewId, it.course, `${it.course} is not a course this term`);
        continue;
      }
      if ([...w.assignments, ...w.unplaced].some((r) => r[0] === st.andrewId && r[1] === it.course)) {
        skip(st.andrewId, it.course, `${it.course} is already in ${st.andrewId}'s plan`);
        continue;
      }
      // 2026-11-09: never into a course the student is exempt from (the save gate refuses it; no override exists)
      if (exemptCourses(ds, st.andrewId).has(it.course)) {
        skip(st.andrewId, it.course, exemptMessage(st.andrewId, it.course));
        continue;
      }
      const to = sectionTo(it);
      // 2026-11-20 (the build plan 3.6: one of, never two): never a second course of an either-or set the student
      // already takes another course of (the save gate refuses it). The hint names the swap that switches instead.
      const held = heldAlternative(ds, w.assignments, st.andrewId, it.course);
      if (held) {
        const letter = to ? to.slice(it.course.length + 1) : (openSectionsFor(ds, w.assignments, st.andrewId, it.course).fits[0]?.section ?? "");
        const hint = letter ? `To switch, ask: swap ${held.course} to ${it.course} ${letter} for ${st.andrewId}.` : `No section of ${it.course} has a seat.`;
        skip(st.andrewId, it.course, `${secondAlternativeMessage(st.andrewId, it.course, held.course, held.key, held.courses)} ${hint}`);
        continue;
      }
      let seatsTo: Seats | null = null;
      let note = "added back; needs a section (shows as unplaced)";
      const citations = [`${st.andrewId} · ${it.course} not in plan`];
      if (to) {
        const sec = ds.sections.find((s) => keyOf(s) === to);
        if (!sec || sec.course !== it.course) {
          skip(st.andrewId, it.course, `${to} is not a section of ${it.course}`);
          continue;
        }
        const loads = sectionGroupLoads(ds.sections, w.assignments);
        const g = loads.get(to)!;
        if (!hasSeat(g)) {
          skip(st.andrewId, it.course, `${to} is full (${seatText(g)}); a section can't go over its max`);
          continue;
        }
        const week = w.assignments.filter((a) => a[0] === st.andrewId);
        const clash = hardConflicts(ds, [...week, [st.andrewId, it.course, to, true]])
          .filter(([, a, b]) => a === to || b === to)
          .map(([, a, b]) => (a === to ? b : a));
        if (clash.length) {
          skip(st.andrewId, it.course, `${to} clashes with ${clash.join(", ")} in this student's week`);
          continue;
        }
        seatsTo = seats(loads, to, +1);
        note = "added back and locked · no conflict";
        citations.push(seatsCitation(loads, to));
      }
      push({
        id: `${st.andrewId}·${it.course}·add${to ? `·${to}` : ""}`,
        kind: "add",
        student: st.andrewId,
        name: st.name ?? null,
        program: st.program,
        course: it.course,
        from: null,
        to,
        seatsFrom: null,
        seatsTo,
        note,
        red: false,
        overCapacity: false,
        actions: [{ kind: "add", andrewId: st.andrewId, course: it.course, ...(to ? { to } : {}) }],
        citations,
      });
    }
  }

  const actions = rows.flatMap((r) => r.actions);
  const idHash = createHash("sha256").update(`${baseVersionId}\u0000${JSON.stringify(actions)}`).digest("hex").slice(0, 16);
  return { id: idHash, baseVersionId, rows, skipped, summary: planSummary(rows, skipped), intents };
}

/** Round 2 (2026-10-31): an Apply's actions are some of the plan's rows, each row whole and in the plan's order (the
 *  person may untick rows, never edit one). store.ts createVersion checks an Ask Apply with it against the plan the
 *  stored intents expand to again on the base version. */
export function selectedActionRows<T extends { actions: readonly AssistantAction[] }>(rows: readonly T[], actions: readonly AssistantAction[]): T[] | null {
  const k = (a: AssistantAction) => JSON.stringify([a.kind, "andrewId" in a ? a.andrewId : null, "course" in a ? a.course : null, "to" in a ? (a.to ?? null) : null, "otherAndrewId" in a ? a.otherAndrewId : null]);
  let i = 0;
  const selected: T[] = [];
  for (const r of rows) {
    if (r.actions.length && i + r.actions.length <= actions.length && r.actions.every((a, j) => k(a) === k(actions[i + j]))) {
      i += r.actions.length;
      selected.push(r);
    }
  }
  return i === actions.length ? selected : null;
}
export const actionsOfRows = (rows: readonly { actions: readonly AssistantAction[] }[], actions: readonly AssistantAction[]): boolean =>
  selectedActionRows(rows, actions) !== null;
/** The refusal when an Ask Apply's actions are not the stored plan's (round 2). */
export const ASK_PLAN_MISMATCH = "These changes are not the plan Ask made (its rows don't match what the plan's request gives on this version). Ask again, then apply the new plan.";

export function planSummary(rows: readonly AskPlanRow[], skipped: readonly AskSkipped[]): string {
  if (!rows.length) return skipped.length ? `Nothing to change · ${skipped.length} skipped` : "Nothing to change";
  const n = (k: AskPlanRow["kind"]) => rows.filter((r) => r.kind === k).length;
  const bits = [
    n("move") ? `${n("move")} move${n("move") === 1 ? "" : "s"}` : "",
    n("place") ? `${n("place")} placement${n("place") === 1 ? "" : "s"}` : "",
    n("switch") ? `${n("switch")} course switch${n("switch") === 1 ? "" : "es"}` : "",
    n("drop") ? `${n("drop")} drop${n("drop") === 1 ? "" : "s"}` : "",
    n("override") ? `${n("override")} over the max` : "",
    n("add") ? `${n("add")} added back` : "",
  ].filter(Boolean);
  const red = rows.filter((r) => r.red).length;
  return [bits.join(", "), red ? `${red} in red` : "", skipped.length ? `${skipped.length} skipped` : ""].filter(Boolean).join(" · ");
}

export function describeSelector(sel: AskSelector): string {
  const who = sel.program ? `${sel.program} students` : "students";
  const where = sel.flag === "unplaced" ? `still unplaced in ${sel.course}` : sel.flag === "conflict" ? `with a time conflict in ${sel.course}` : sel.section ? `in ${sel.section}` : `in ${sel.course}`;
  return `${who} ${where}`;
}

// ---------- the typed group forms (no model) ----------

const LEAD = String.raw`^\s*(?:(?:please|pls|kindly)\s+|(?:can|could|would|will)\s+you\s+(?:please\s+)?|i\s+(?:want|need|would\s+like)\s+(?:you\s+)?to\s+)?`;
const END = String.raw`(?:\s*,?\s+(?:please|pls|thanks|thank\s+you))?\s*[.!?]?\s*$`;
const COURSE = String.raw`(\d{2})-?(\d{3})`;
const LETTER = String.raw`([A-Za-z]\d{0,2})`;
const ALL = String.raw`(?:all|every|each|everyone|everybody|any)\s+(?:of\s+)?(?:the\s+)?`;
const MOVE = String.raw`(?:move|switch|transfer|shift|reassign|put|place)`;
const TARGET = String.raw`(?:(?:section\s+)?(?:${COURSE}\s+)?${LETTER}|(a\s+different\s+section|another\s+section|other\s+sections?|different\s+sections?|open\s+sections?))`;
const OVER = String.raw`(?:even\s+if\s+(?:it(?:'s|’s|\s+is)\s+)?full|even\s+(?:if|when)\s+(?:it(?:'s|’s|\s+is)\s+)?over\s+(?:the\s+)?(?:max|capacity)|over\s+(?:the\s+)?(?:max|capacity)|over\s+capacity|regardless(?:\s+of\s+(?:seats|capacity|the\s+max))?|anyway|ignoring\s+(?:the\s+)?(?:max|capacity|seats))`;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const courseOf = (a: string, b: string) => `${a}-${b}`;

/** The request as one of the group forms, or null. `programs` are the term's program names (any case). */
export function parseGroupCommand(question: string, programs: readonly string[]): AskIntent | null {
  const q = normalize(question).trim().replace(/\s+/g, " ");
  // a program name, followed by a space or the end of the sentence ("…conflicts in BIDA")
  const prog = programs.length ? String.raw`(?:(${programs.map(esc).join("|")})\b\s*)?` : "()";
  const who = String.raw`${ALL}${prog}(?:students?|people|everyone)?\s*`;
  const target = (m: RegExpExecArray, i: number): string | null => {
    // m[i], m[i+1] = an explicit course before the letter, m[i+2] = the letter, m[i+3] = "a different section"
    if (m[i + 3]) return null;
    return m[i + 2] ? (m[i] && m[i + 1] ? `${courseOf(m[i], m[i + 1])} ${m[i + 2].toUpperCase()}` : m[i + 2].toUpperCase()) : null;
  };
  // move every MISM student (in|from) 95-703 [A] (to|into) B | a different section
  let re = new RegExp(`${LEAD}${MOVE}\\s+${who}(?:who\\s+(?:are|is)\\s+|that\\s+(?:are|is)\\s+)?(?:in|from|out\\s+of)\\s+${COURSE}(?:\\s+(?:section\\s+)?${LETTER})?\\s+(?:to|into)\\s+${TARGET}${END}`, "i");
  let m = re.exec(q);
  if (m) {
    const c = courseOf(m[2], m[3]);
    const to = target(m, 5);
    const letter = m[4] ? `${c} ${m[4].toUpperCase()}` : undefined;
    return { kind: "move_group", select: { course: c, program: m[1] || undefined, section: letter }, to: to && !to.includes(" ") ? `${c} ${to}` : to };
  }
  // move every MISM student (still needing|unplaced in|without a seat in|who still need(s)) 95-891 (to|into) A
  re = new RegExp(`${LEAD}${MOVE}\\s+${who}(?:who\\s+)?(?:(?:still\\s+)?(?:need(?:s|ing)?|without\\s+a\\s+(?:seat|section)\\s+in|unplaced\\s+in|not\\s+(?:yet\\s+)?placed\\s+in|missing)\\s+)${COURSE}\\s+(?:to|into|in)\\s+${TARGET}${END}`, "i");
  m = re.exec(q);
  if (m) {
    const c = courseOf(m[2], m[3]);
    const to = target(m, 4);
    return { kind: "move_group", select: { course: c, program: m[1] || undefined, flag: "unplaced" }, to: to && !to.includes(" ") ? `${c} ${to}` : to };
  }
  // move every BIDA student with a (time) conflict in 95-703 (to|into) B | a different section
  re = new RegExp(`${LEAD}${MOVE}\\s+${who}(?:who\\s+(?:have|has)\\s+|with\\s+)(?:a\\s+|an\\s+)?(?:time\\s+)?(?:conflicts?|clash(?:es)?)\\s+(?:in|with|on)\\s+${COURSE}\\s+(?:to|into)\\s+${TARGET}${END}`, "i");
  m = re.exec(q);
  if (m) {
    const c = courseOf(m[2], m[3]);
    const to = target(m, 4);
    return { kind: "move_group", select: { course: c, program: m[1] || undefined, flag: "conflict" }, to: to && !to.includes(" ") ? `${c} ${to}` : to };
  }
  // move all BIDA students into 95-866 A (round 8, QA A4): everyone with the target's course in their plan, whatever
  // section they are in now, into that section
  re = new RegExp(`${LEAD}${MOVE}\\s+${who}(?:to|into|in)\\s+(?:section\\s+)?${COURSE}\\s+(?:section\\s+)?${LETTER}${END}`, "i");
  m = re.exec(q);
  if (m) {
    const c = courseOf(m[2], m[3]);
    return { kind: "move_group", select: { course: c, program: m[1] || undefined }, to: `${c} ${m[4].toUpperCase()}` };
  }
  // add 93-861 back for <student> | add the 93-861 requirement for <student> | give <student> 93-861 back (round 8, QA A10)
  re = new RegExp(`${LEAD}(?:add|give|restore)\\s+(?:the\\s+)?${COURSE}(?:\\s+(?:section\\s+)?${LETTER})?(?:\\s+requirement)?(?:\\s+back)?\\s+(?:for|to)\\s+(.+?)(?:'s\\s+plan)?${END}`, "i");
  m = re.exec(q);
  if (m) return { kind: "add_requirement", andrewId: m[4].trim(), course: courseOf(m[1], m[2]), to: m[3] ? `${courseOf(m[1], m[2])} ${m[3].toUpperCase()}` : null };
  // put <student> back in 93-861 [A]
  re = new RegExp(`${LEAD}(?:put|place|add)\\s+(.+?)\\s+back\\s+(?:in|into|on|to)\\s+(?:the\\s+)?${COURSE}(?:\\s+(?:section\\s+)?${LETTER})?${END}`, "i");
  m = re.exec(q);
  if (m) return { kind: "add_requirement", andrewId: m[1].trim(), course: courseOf(m[2], m[3]), to: m[4] ? `${courseOf(m[2], m[3])} ${m[4].toUpperCase()}` : null };
  // drop 93-861 for every MEIM student | for everyone | drop the 93-861 requirement for all MEIM
  re = new RegExp(`${LEAD}(?:drop|remove|waive)\\s+(?:the\\s+)?${COURSE}(?:\\s+requirement)?\\s+for\\s+(?:${ALL}${prog}(?:students?|people)?|everyone|everybody|all)${END}`, "i");
  m = re.exec(q);
  if (m) return { kind: "drop_requirement", course: courseOf(m[1], m[2]), program: m[3] || undefined };
  // drop 93-861 for <student>  (the student is resolved by the caller)
  re = new RegExp(`${LEAD}(?:drop|remove|waive)\\s+(?:the\\s+)?${COURSE}(?:\\s+requirement)?\\s+for\\s+(.+?)${END}`, "i");
  m = re.exec(q);
  if (m) return { kind: "drop_requirement", course: courseOf(m[1], m[2]), andrewId: m[3].trim() };
  // put <student> in 95-703 A even if it's full | over the max; round 8.2 fix (review finding 2): with the section the
  // students come from, "move <ids> [from | out of | in] 95-703 A to [95-703] C even if it's full", read as the source
  // (the list's words), never swallowed into the student ("I don't see x1 and x2 from 95-703 A"). The course is the
  // source's, so a target in another course is said to be one (overMaxAcrossCourses), and the source letter is checked.
  re = new RegExp(`${LEAD}${MOVE}\\s+(.+?)(?:\\s+(?:(?:from|out\\s+of|in)\\s+)?${COURSE}(?:\\s+(?:section\\s+)?${LETTER})?)?\\s+(?:in|into|to)\\s+(?:section\\s+)?(?:${COURSE}\\s+)?(?:section\\s+)?${LETTER}\\s*,?\\s+${OVER}${END}`, "i");
  m = re.exec(q);
  if (m && (m[2] || m[5])) {
    const source = m[2] ? courseOf(m[2], m[3]) : null;
    const target = m[5] ? courseOf(m[5], m[6]) : source!;
    return { kind: "override_capacity", andrewId: m[1].trim(), course: source ?? target, to: `${target} ${m[7].toUpperCase()}`, ...(source && m[4] ? { from: `${source} ${m[4].toUpperCase()}` } : {}) };
  }
  // fix the clashes in | involving | with 90-718 (round 2): only the clashes of that course, moved within it
  re = new RegExp(`${LEAD}(?:fix|resolve|clear)\\s+(?:all\\s+(?:of\\s+)?)?(?:the\\s+)?(?:time\\s+)?(?:conflicts?|clash(?:es)?)\\s+(?:in|involving|with|of)\\s+(?:the\\s+)?${COURSE}${END}`, "i");
  m = re.exec(q);
  if (m) return { kind: "fix_conflicts", course: courseOf(m[1], m[2]) };
  // fix all the time conflicts [in MISM | for all MISM students]
  re = new RegExp(`${LEAD}(?:fix|resolve|clear)\\s+(?:all\\s+(?:of\\s+)?)?(?:the\\s+)?(?:time\\s+)?(?:conflicts?|clash(?:es)?)(?:\\s+(?:in|for)\\s+(?:${ALL})?${prog}(?:students?|people)?)?${END}`, "i");
  m = re.exec(q);
  if (m) return { kind: "fix_conflicts", program: m[1] || undefined };
  return null;
}

/** A one-student command from the strict parser as an intent; `scope` resolves the student by ID or name. */
export function intentOfCommand(cmd: ChangeCommand, scope: readonly Student[]): { intent: AskIntent } | { unknown: string } {
  const who = resolveCommandStudent(cmd, scope);
  if ("unknown" in who) return { unknown: cmd.who };
  const aid = who.student.andrewId;
  if (cmd.kind === "fix") return { intent: { kind: "fix_conflicts", andrewId: aid } };
  if (cmd.kind === "swap") return { intent: { kind: "switch", andrewId: aid, course: cmd.course, to: `${cmd.toCourse} ${cmd.section}` } };
  const to = cmd.section === null ? null : cmd.section.includes(" ") ? cmd.section : `${cmd.course} ${cmd.section}`;
  if (cmd.kind === "put") return { intent: { kind: "place", andrewId: aid, course: cmd.course, to } };
  return { intent: { kind: "move", andrewId: aid, course: cmd.course, to, ...(cmd.from ? { from: cmd.from } : {}) } };
}

/** One request's intents for a list of IDs, and the IDs the run doesn't have. */
export interface IdIntents {
  intents: AskIntent[];
  unknown: string[];
}

/** `one` for each typed ID, in order: an ID typed twice is one intent, an unknown one typed twice is named once. */
function perId(ids: readonly string[], one: (raw: string) => { intent: AskIntent } | { unknown: string }): IdIntents {
  const intents: AskIntent[] = [];
  const unknown: string[] = [];
  const student = (it: AskIntent) => ("andrewId" in it ? it.andrewId : undefined);
  for (const raw of ids) {
    const r = one(raw);
    if ("unknown" in r) {
      if (!unknown.some((u) => u.toLowerCase() === raw.toLowerCase())) unknown.push(raw);
    } else if (!intents.some((it) => student(it) === student(r.intent))) {
      intents.push(r.intent);
    }
  }
  return { intents, unknown };
}

/**
 * A list of IDs (round 8, QA A4; round 8.2, review §4.2: with the section they come from): "move x00000001, x00000002
 * and x00000004 to 95-703 B", "move test0004, test0007, and test0022 from 90-713 A to 90-714 A". The grammar is
 * parseIdList's (ask-auto.ts, shared with the advisor Ask). One move intent per ID, of the course the students hold
 * (the source course when one is named, so a target in another course plans as a switch, or is skipped with the
 * reason), the students resolved in `scope`. IDs the run doesn't have come back in `unknown`, each once, for the
 * caller to name one by one. Null when the sentence is not this form (one ID is the strict parser's job). IDs with no
 * digit ("qzx and wvut") read as a list when one of them is in `scope` (round 8.2 fix, review finding 1).
 */
export function parseIdListCommand(question: string, scope: readonly Student[]): IdIntents | null {
  const list = parseIdList(question, scope);
  if (!list) return null;
  return perId(list.ids, (raw) => {
    const who = resolveStudent(raw, scope);
    return "unknown" in who ? { unknown: raw } : { intent: { kind: "move", andrewId: who.student.andrewId, course: list.course, to: list.to, ...(list.from ? { from: list.from } : {}) } };
  });
}

/**
 * A one-student form whose "who" is a list of IDs (round 8.2): "swap 90-707 to 90-711 B for x1, x2 and x3", "fix the
 * conflicts for x1 and x2", "move x1, x2 to a different section of 95-703", "put x1, x2 in 95-891", or a move or put
 * parseIdList doesn't read. The command once per ID (intentOfCommand), so each student is resolved alone and an unknown
 * one is named alone, never the whole list as one student nobody is called ("I don't see x1, x2 and x3"). Null when the
 * sentence is no strict form or its "who" is not a list of IDs (one ID, a name or a list of names keep the one-student
 * path). Kept apart from parseIdListCommand on purpose: "move <ids> to 95-703" names no section, so it is no ID-list
 * move (that stays null, as the speed tests pin), and here it reads as the "a different section" form, as one ID would.
 */
export function idListOfCommand(question: string, scope: readonly Student[]): IdIntents | null {
  const cmd = parseChangeCommand(question);
  const ids = cmd ? idListOf(cmd.who, scope) : null;
  if (!cmd || !ids) return null;
  return perId(ids, (raw) => intentOfCommand({ ...cmd, who: raw }, scope));
}

/**
 * A group form that names its student by text, when that text is a list of IDs (round 8.2): "drop 95-703 for x1 and
 * x2", "put x1, x2 in 95-703 A even if it's full", "add 94-704 back for x1, x2". The intent once per ID, each resolved
 * in `scope`. Null when the intent names no student, or one, or a name: resolveIntentStudents' job.
 */
export function listIntentsOf(intent: AskIntent, scope: readonly Student[]): IdIntents | null {
  if ((intent.kind !== "drop_requirement" && intent.kind !== "override_capacity" && intent.kind !== "add_requirement") || !intent.andrewId) return null;
  const ids = idListOf(intent.andrewId, scope);
  if (!ids) return null;
  return perId(ids, (raw) => {
    const who = resolveStudent(raw, scope);
    return "unknown" in who ? { unknown: raw } : { intent: { ...intent, andrewId: who.student.andrewId } };
  });
}

/** Group intents that name a student by text (drop … for <name>, put <name> in … even if full, add … back for <name>):
 *  resolve to an ID. */
export function resolveIntentStudents(intent: AskIntent, scope: readonly Student[]): { intent: AskIntent } | { unknown: string } {
  if ((intent.kind === "drop_requirement" || intent.kind === "override_capacity" || intent.kind === "add_requirement") && intent.andrewId) {
    const who = resolveStudent(intent.andrewId, scope);
    if ("unknown" in who) {
      // "drop 93-861 for everyone" may also arrive as andrewId "everyone"; the caller already tried the group form
      return { unknown: intent.andrewId };
    }
    return { intent: { ...intent, andrewId: who.student.andrewId } };
  }
  return { intent };
}

/** For tests and the client: the sentence the plan card opens with. */
export function planIntro(plan: AskPlan): string {
  if (!plan.rows.length) {
    // a reason that already ends in a period keeps one period (round 8, QA A11)
    return plan.skipped.length === 1 ? `Nothing to apply: ${plan.skipped[0].reason.replace(/\.\s*$/, "")}.` : plan.skipped.length ? `Nothing to apply. ${plan.skipped.length} students were skipped (reasons below).` : "Nothing to apply.";
  }
  const red = plan.rows.filter((r) => r.red).length;
  return `Here is the plan: ${plan.summary}. ${red ? "The rows in red drop a requirement or go over a section's max; untick any you don't want. " : ""}Nothing changes until you press Apply.`;
}

export const nameOrId = (s: { andrewId: string; name?: string | null }) => (s.name ? `${s.andrewId} · ${nameForms(s.name)[0] ?? s.name}` : s.andrewId);

const words = (text: string) => normalize(text).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * The students the request names by name ("Alan Turing", "Turing, Alan", "Jose Garcia" for José García, and round 2,
 * "Shevchenko" where a person goes when one student has that name), by position in the request, at most `max`: the
 * shared reader's (ask-resolve.ts resolvePeople) named students, plus every student a full name two of them share
 * spells (the route asks which one before any change). The model's catalog holds Andrew IDs only; for a free-form
 * sentence that names someone, the server adds ID · name for these students alone, so the model can map the name and
 * still never sees the rest of the list.
 */
export function namesInRequest(request: string, students: readonly { andrewId: string; name?: string | null }[], max = 10): { andrewId: string; name: string }[] {
  const out: { andrewId: string; name: string }[] = [];
  for (const m of resolvePeople(request, students)) {
    if (m.by === "id" || m.by === "pronoun") continue;
    const fit = m.resolution.kind === "unique" ? [m.resolution.value] : m.resolution.kind === "ambiguous" && m.by === "name" ? m.resolution.candidates : [];
    for (const s of fit) if (s.name && !out.some((o) => o.andrewId === s.andrewId)) out.push({ andrewId: s.andrewId, name: nameForms(s.name)[0] ?? s.name });
  }
  return out.slice(0, max);
}

// ---------- the route's words and small decisions (here so node:test can pin them; a route file exports handlers only) ----------

/** Where Ask looked for a student: the term on screen, its working run (plans are versions of that run) and the term's
 *  status (only an open term can be built again). */
export interface AskWhere {
  term: string;
  run: number;
  status: TermStatus;
}
/** A student the request names that the working run doesn't have. With `where` (round 8.1) the reply names the term and
 *  the run, so a person on another term, or on a run built before the newest upload, can tell why. */
export const NOT_IN_TERM = (who: string, where?: Pick<AskWhere, "term" | "run">) =>
  `I don't see ${who} in ${where ? `${where.term}, Run #${where.run}` : "this term"}. Use the Andrew ID, or the name as the student list spells it.`;

/** Going over a section's max is a move within one course (round 8.2 fix, review finding 2): the plain sentence for a
 *  request that names a section of another course, so a switch is never answered "I don't see". */
export const overMaxOneCourse = (courseCode: string, to: string) =>
  `Going over a section's max works only within one course, and ${to} is not a section of ${courseCode}. To switch to ${to.split(" ")[0]}, ask without "even if it's full": a switch needs a free seat.`;
/** overMaxOneCourse's sentence when an "even if it's full" intent's target is a section of another course than the
 *  one the student holds, else null. The route answers a typed one with it before any student is looked up. */
export function overMaxAcrossCourses(it: AskIntent): string | null {
  return it.kind === "override_capacity" && it.to.split(" ")[0] !== it.course ? overMaxOneCourse(it.course, it.to) : null;
}

/**
 * The term's newest upload when the working run was not built on it, nor on a dataset derived from it (the newest
 * upload plus the course picks): the one dataset a student the run doesn't have is looked up in (round 8.1). Null when
 * the run already holds the newest upload's students. Only ever used to word a refusal: plans are versions of the run
 * and are checked against the run's own dataset.
 */
export function newerUploadId(latestDatasetId: string | null | undefined, runDatasetId: string, runDataset: { derived?: boolean; baseDatasetId?: string } | null): string | null {
  if (!latestDatasetId || latestDatasetId === runDatasetId) return null;
  if (runDataset?.derived === true && runDataset.baseDatasetId === latestDatasetId) return null;
  return latestDatasetId;
}

/**
 * The reply for the students a request names that the working run doesn't have (round 8.1). Those the term's newest
 * upload has (`newest`, its students; null when the run is on the newest upload) need a new build, said in one
 * sentence; the rest get NOT_IN_TERM, naming the term and the run. `who` as typed (IDs or names), in order. Only an
 * open term is told to build again (round 8.1 review): a final or archived term refuses a build, so the sentence names
 * the run the term keeps, and on a final term the way back (Undo final, as finalNoProposals says).
 */
export function notInRunReply(who: readonly string[], where: AskWhere, newest: readonly Student[] | null): string {
  const inNewest = newest ? who.filter((w) => !("unknown" in resolveStudent(w, newest))) : [];
  const missing = who.filter((w) => !inNewest.includes(w));
  const parts: string[] = [];
  if (inNewest.length) {
    const one = inNewest.length === 1;
    const lead = `${inNewest.join(" and ")} ${one ? "is" : "are"} in the newest upload but not in Run #${where.run}`;
    if (where.status === "open") parts.push(`${lead}. Build again to include ${one ? "it" : "them"}.`);
    else if (where.status === "final") parts.push(`${lead}, the run this final term keeps. An admin can take it back from final first with Undo final (admin) on Export, then build again.`);
    else parts.push(`${lead}, the run this ${where.status} term keeps.`);
  }
  if (missing.length) parts.push(NOT_IN_TERM(missing.join(" and "), where));
  return parts.join(" ");
}
/** The typed forms the hints list: the changes Ask plans without a model (round 8.2: the list form, "move <Andrew ID>,
 *  <Andrew ID> from <course> <section> to <section>"), the schedule's own questions, and the ones across terms. */
const CHANGE_FORMS =
  "move <student> <course> to <section> · move <Andrew ID>, <Andrew ID> from <course> <section> to <section> · move <student> to a different section of <course> · put <student> in <course> <section> · move every <program> student in <section> to <section> · drop <course> for every <program> student · fix all the time conflicts in <program> · set <room> to <seats> seats · add room <room> with <seats> seats · remove room <room>";
const QUESTION_FORMS = "schedule <Andrew ID or name> · sections <course> · who is in <section> · who is in both <course> and <course> · needs attention · full · summary · what rooms do we have · how many seats does <room> have";
const TERM_FORMS = "how many <program> students took <course> in <term> · who was in <section> last fall · compare <term> with this year";
/** The hints name the settings panel by its title (round 8.1): "Model key", under Settings (settings/ModelKey.tsx). */
const ADD_A_KEY = "For anything else in free words, the App owner adds a model key under Settings › Model key (or sets one on the server).";
export const NO_MODEL_HINT = `I can do typed changes without a model: ${CHANGE_FORMS}. ${ADD_A_KEY}`;
/** The same hint where only questions are possible: a final or archived term, a viewer, or another term named in the
 *  request. It lists the question forms (the schedule's, the rooms' and the cross-term ones) instead of the change forms. */
export const NO_MODEL_QUESTIONS_HINT = `I can answer from the stored schedules without a model: ${QUESTION_FORMS} · ${TERM_FORMS}. ${ADD_A_KEY}`;
/** The same with one term on file (round 8, QA A8): no cross-term forms to offer. */
export const NO_MODEL_QUESTIONS_HINT_ONE_TERM = `I can answer from the stored schedule without a model: ${QUESTION_FORMS}. ${ADD_A_KEY}`;
/** Round 8 (review of PR 170): where the hint is said, so each of its sentences is true there. "no_key": no model key is
 *  set up (the hints above). "off": Ask's model is off on purpose (the switch under Settings › Model key, or a daily
 *  budget too small for a call: the server's kill switch), so adding a key is not what it needs. "down": the model is
 *  set up but can't be used now, an outage or a call that failed (the reply says so first, ask-backup-text.ts
 *  askDownText), so no key is missing. "read": the model read the request and gave no plan or answer, so "without a
 *  model" and "adds a model key" were untrue there. */
export type HintPath = "no_key" | "off" | "down" | "read";
const SWITCHED_OFF = "Ask's model is switched off, so Ask can't read anything else in free words.";
const NOT_READ = "I couldn't turn that into a change or an answer.";
const questionForms = (hasOtherTerms: boolean) => (hasOtherTerms ? `${QUESTION_FORMS} · ${TERM_FORMS}` : QUESTION_FORMS);
const schedules = (hasOtherTerms: boolean) => (hasOtherTerms ? "schedules" : "schedule");
export function noModelQuestionsHint(hasOtherTerms: boolean, path: HintPath = "no_key"): string {
  if (path === "no_key") return hasOtherTerms ? NO_MODEL_QUESTIONS_HINT : NO_MODEL_QUESTIONS_HINT_ONE_TERM;
  if (path === "read") return `${NOT_READ} These questions work from the stored ${schedules(hasOtherTerms)}: ${questionForms(hasOtherTerms)}.`;
  const forms = `I can answer from the stored ${schedules(hasOtherTerms)} without a model: ${questionForms(hasOtherTerms)}.`;
  return path === "off" ? `${forms} ${SWITCHED_OFF}` : forms;
}
/** The hint for the situation: change forms where a change could be planned, question forms everywhere else. */
export function noModelHint(questionsOnly: boolean, hasOtherTerms = true, path: HintPath = "no_key"): string {
  if (questionsOnly) return noModelQuestionsHint(hasOtherTerms, path);
  if (path === "no_key") return NO_MODEL_HINT;
  if (path === "read") return `${NOT_READ} These typed changes work: ${CHANGE_FORMS}.`;
  const forms = `I can do typed changes without a model: ${CHANGE_FORMS}.`;
  return path === "off" ? `${forms} ${SWITCHED_OFF}` : forms;
}

// ---------- a sentence that names nothing the term knows (round 8, QA A9) ----------
/** Verbs and question words Ask reads, plus the words of its own forms; a sentence with none of these and nothing of
 *  the term in it (no course, section, program, ID, name or year) is not understood, whatever the model might make of it. */
const KNOWN_WORD_RE =
  /^(?:move|put|place|assign|switch|swap|transfer|shift|reassign|drop|remove|waive|fix|resolve|clear|add|give|restore|enrol+|register|lock|unlock|set|who|whom|what|which|how|many|when|where|why|is|are|was|were|does|do|did|can|could|would|list|show|tell|summary|summari[sz]e|help|schedule|sections?|seats?|full|needs?|attention|conflicts?|clash(?:es)?|unplaced|placed|students?|compare|comparison|versus|vs|difference|differences|term|semester|fall|spring|summer|year|undo|revert|only|not|except|without|yes|ok|okay|apply|again|everyone|everybody|all|every|each|programs?|courses?|max|capacity|rooms?|over|under|balance|roster|export|download|print|hi|hello|open|free|different|another|other|verify|check|confirm|changes?|edits?|applied|implemented|saved)$/i;
export function recognizesNothing(request: string, students: readonly { andrewId: string; name?: string | null }[], programs: readonly string[]): boolean {
  const q = normalize(request);
  if (/\d{2}\s*-?\s*\d{3}/.test(q)) return false; // a course or a section
  const toks = words(q);
  if (!toks.length) return false; // nothing typed: the help text answers that
  const ids = new Set(students.map((s) => s.andrewId.toLowerCase()));
  const names = new Set(students.flatMap((s) => words(s.name ?? "")));
  const progs = new Set(programs.map((p) => p.toLowerCase()));
  return !toks.some((t) => ids.has(t) || names.has(t) || progs.has(t) || KNOWN_WORD_RE.test(t) || /^(?:19|20)\d{2}$/.test(t));
}
/** The not-understood reply: three examples that always work (the third reaches another term only when one is on file). */
export const notUnderstood = (hasOtherTerms: boolean): string =>
  `I didn't understand that. Try one of these: move x00000003 95-703 to C · who is still unplaced in BIDA? · ${hasOtherTerms ? "how many MISM students took 95-703 last fall" : "sections 95-703"}.`;
export const STILL_MANUAL = "Locks, program mappings, access, roles and settings stay manual (the Students page, Access and Settings).";
export const STILL_MANUAL_RE = /^\s*(?:(?:please|pls|kindly)\s+|(?:can|could|would|will)\s+you\s+(?:please\s+)?)?(?:lock|unlock|map|remap|exempt)\b/i;
/** "verify the changes", "did my edits go through?", "were the changes applied?" (2026-10-30): a question about the
 *  last Ask change, not about the schedule. Needs both a checking word and the change itself, so "check conflicts for
 *  MISM" and "which students did change sections" stay ordinary questions; the route also skips it when the request
 *  names a course, section, student or program. */
export const VERIFY_RE =
  /\b(?:verify|confirm|check|make\s+sure|did|do|does|have|has|were|was|is|are)\b.*(?:\b(?:the|my|our|that|those|these|last|ask'?s?)\s+(?:changes?|edits?)\b|\bchanges?\s+(?:went|go|have|has|were|was|been|got|actually)\b|\b(?:applied|implemented|went\s+through|go(?:ne)?\s+through|took\s+effect|take\s+effect|saved)\b)/i;

/** A typed "undo", "undo that change", "undo the most recent change", "take it back" (2026-10-31: Ask offers the newest
 *  Ask change still in effect with its Undo button; the words alone undo nothing, the button's confirm does). */
export const UNDO_RE = /^\s*(?:(?:please|pls|kindly)\s+|(?:can|could|would|will)\s+you\s+(?:please\s+)?)?(?:undo|revert|roll\s*back|take\s+(?:that|it|this|the\s+last\s+(?:one|change))\s+back)\b/i;
/** The answer to "undo …" with the change it would take back; the Undo button under it asks to confirm. */
export const undoOffer = (versionNumber: number, request: string, rows: number) =>
  `The most recent Ask change is version ${versionNumber} ("${request}", ${rows} row${rows === 1 ? "" : "s"}). Press Undo to take it back; rows someone changed since stay as they are.`;
export const UNDO_NOTHING = "There is no Ask change on the working run to undo. A change made on Review is undone there with Undo last change.";
export const UNDO_READ_ONLY = "Only someone who can edit this term can undo a change, and only while the term is open.";
/** Round 8: a plan is made on the term's working run; a page on an older run can't apply one. */
export const NOT_HEAD_RUN = "Plans are made on the working run; the run on screen is not it. Open the working run first.";
/** Round 8 code review: a plan is computed on the latest version, so a page showing an older one is told, instead of
 *  getting a card that says the schedule moved on however often it asks again. */
export const notLatestVersion = (latest: number) => `Plans are made on the latest version, v${latest}; this page shows an older one. Reload the page, then ask again.`;

/** A question (answered from the schedule, no model) rather than a request for a change the typed forms missed. A
 *  comparison of terms ("compare Fall 2025 with this year", "95-703 vs last fall", "the difference between …") is one,
 *  and so is "any section over its max" (round 8.1), but only with no change verb in it (round 8.1 review): "anyone in
 *  95-703 A move to B" goes on to the model, or the hint that lists the group-move form. Round 2: "count of …" and
 *  "number of …" are too; it lives with the request's reader (ask-resolve.ts), which says question or change. */
export { looksLikeQuestion } from "./ask-resolve";

/** A question that wants reasoning, not a lookup (2026-10-30, found on production: "which two courses cause the most
 *  unplaced requests, and what could the office do about each?" got the raw unplaced list, never the model): why,
 *  explain, options, advice, what could/should we do, in the worst shape. With a model on, the route asks the
 *  model first and keeps the schedule's own answer as the fallback. A change verb makes it a change request instead. */
export const asksForAnalysis = (text: string): boolean =>
  !ANY_CHANGE_WORD_RE.test(text) &&
  /\b(?:why|how\s+come|explain|recommend(?:ation)?s?|suggest(?:ion)?s?|advice|advise|(?:my|our|the|what|any|their)\s+options|options\s+for|what\s+(?:could|should|can|would)\s+(?:i|we|they|the\s+office)\s+do\b|what\s+should\s+(?:i|we)\b|what\s+to\s+do|best\s+way|(?:worst|best)\s+(?:shape|off)|priorit(?:y|ies|ise|ize))\b/i.test(text);

/** "only the MISM ones", "not x00000003", "except BIDA", "yes": narrow the previous plan's group intents, leave out a
 *  program or one student, or repeat it, without a model. Anything else is a new request. Round 2 (2026-10-31): "except
 *  BIDA" leaves BIDA out of a group move (exceptPrograms) and drops the program's own intents; a word that leaves
 *  nobody out is a new request, never the previous plan again unchanged. `students` (the scope) reads a name or ID. */
export function refineIntents(previous: AskIntent[], request: string, programs: readonly string[], students: readonly { andrewId: string; name?: string | null; program?: string }[] = []): AskIntent[] | null {
  const q = request.trim().toLowerCase();
  const prog = programs.find((p) => new RegExp(`\\b${esc(p)}\\b`, "i").test(request));
  const only = /^\s*(?:only|just)\s+(?:the\s+)?(\S+)(?:\s+(?:ones|students|people))?\s*[.!?]?\s*$/i.exec(request);
  if (only && prog) {
    // round 2 integrated review (2026-10-31): a change for one student of another program goes too ("only the MHI
    // ones" kept x00000913's MPPA move, and the plan was refused)
    const programOf = new Map(students.map((s) => [s.andrewId.toLowerCase(), s.program ?? ""]));
    const kept = previous.flatMap((it): AskIntent[] =>
      "andrewId" in it && it.andrewId
        ? (programOf.get(it.andrewId.toLowerCase()) ?? "").toLowerCase() === prog.toLowerCase()
          ? [it]
          : []
        : it.kind === "move_group"
          ? [{ ...it, select: { ...it.select, program: prog } }]
          : (it.kind === "drop_requirement" || it.kind === "fix_conflicts") && !it.andrewId
            ? [{ ...it, program: prog }]
            : [it],
    );
    return kept.length ? kept : null;
  }
  const without = /^\s*(?:but\s+)?(?:not|except(?:\s+for)?|without|skip|leave\s+out|excluding)\s+(?:the\s+)?(.+?)(?:\s+(?:ones|students|people))?\s*[.!?]?\s*$/i.exec(request);
  if (without) {
    // round 2 re-review (2026-10-31): every one of a list ("leave out Daniel Kim, Clara Whitfield", "… and …"): only the
    // first was left out; one that names no program and no student makes it a new request (asked about there)
    const parts = without[1].split(/\s*(?:,|\band\b|\bor\b)\s*/i).map((x) => x.trim().replace(/^the\s+/i, "")).filter(Boolean);
    const leftOut: string[] = [];
    const skipIds = new Set<string>();
    for (const said of parts) {
      const p = programs.find((x) => x.toLowerCase() === said.toLowerCase());
      if (p) {
        leftOut.push(p);
        continue;
      }
      const who = students.find((s) => s.andrewId.toLowerCase() === said.toLowerCase()) ?? (students.length ? ((r) => (r.kind === "unique" ? r.value : null))(whoOf(said, students)) : null);
      if (who) skipIds.add(who.andrewId.toLowerCase());
      else if (students.length || !/^[a-z][a-z0-9._-]*\d[a-z0-9._-]*$/i.test(said)) return null;
      else skipIds.add(said.toLowerCase()); // an Andrew ID with no scope to check it against
    }
    const kept = previous.flatMap((it): AskIntent[] => {
      const sel = it.kind === "move_group" ? it.select : null;
      const progOf = (sel?.program ?? ("program" in it ? it.program : undefined))?.toLowerCase();
      if (progOf && leftOut.some((p) => p.toLowerCase() === progOf)) return [];
      if ("andrewId" in it && it.andrewId && skipIds.has(it.andrewId.toLowerCase())) return [];
      if (it.kind === "move_group") {
        const ids = students.filter((s) => skipIds.has(s.andrewId.toLowerCase())).map((s) => s.andrewId);
        return [{ ...it, select: { ...it.select, ...(leftOut.length ? { exceptPrograms: [...new Set([...(it.select.exceptPrograms ?? []), ...leftOut])] } : {}), ...(ids.length ? { exceptIds: [...new Set([...(it.select.exceptIds ?? []), ...ids])] } : {}) } }];
      }
      return [it];
    });
    return kept.length && JSON.stringify(kept) !== JSON.stringify(previous) ? kept : null;
  }
  if (/^\s*(?:yes|ok|okay|do it|go ahead|apply|sure|yes please|again)\s*[.!?]?\s*$/i.test(q)) return previous;
  return null;
}
