// Questions about the exemptions sheet (2026-11-20, the owner's build plan 3.1, 3.5 and 5.1): the Master cells the
// build does not use until Erin answers on Upload. Pure (no Firebase): safe for node:test, the browser and the server.
//
// Three kinds:
//  - "unreadable": a cell the one cell reader could not read as Exempt or a course (scheduler/school_bundle.py
//    read_exemption_cell; exempt-cell.ts readCell). The build uses none of that requirement's cells.
//  - "disagree": two tabs give one student different results for one requirement. The build uses neither.
//  - "map": the Curriculum map lists one course of an either-or set for a program, and the Master places (or exempts)
//    some of its students through another member (MS-DA 90-777 against 90-711 letters). One question per program and
//    pair, with two choices. Built from validate's placement_impact rows (mapQuestions).
// Every answer becomes an ordinary Master mark (COURSE_MARK) in the dataset the build uses (applySheetAnswers), before
// Erin's program picks, so the order is: exemption, then placement, then her answers here, then a program pick.
// Nothing is answered for her. The cell's text is shown only from the page's own Convert answer and is never stored.
import { COURSE_MARK, isCourseNumber } from "./choices";
import { groupsFor } from "./final-check";
import { FIRESTORE_DOC_LIMIT, firestoreValueSize } from "./firestore-size";
import type { Dataset, PlacementImpactRow } from "./types";

export type SheetQuestionKind = "unreadable" | "disagree" | "map";

/** One Master cell behind a question: the tab ("Students" for the Students tab), its row, the column's or tab's course
 *  ("" for a tab named for no course), how it read and what it says. `text` is only on a question from this page's
 *  Convert answer, never on one read back from the server. */
export interface SheetCell {
  sheet: string;
  row: number;
  course: string;
  read: "exempt" | "placement" | "unreadable";
  /** "EXEMPT", the course a placement names, or "" */
  value: string;
  section: string;
  why: string;
  named: string;
  text?: string;
}
export interface SheetOption {
  id: string;
  label: string;
}
export interface SheetQuestion {
  /** "<andrew id>|<requirement>" for a cell question; "map|<program>|<placed>|<listed>" for a map question */
  id: string;
  kind: SheetQuestionKind;
  andrewId?: string;
  program?: string;
  courses: string[];
  label: string;
  cells?: SheetCell[];
  /** a map question: the course the Master placed into (or "EXEMPT"), the column of an EXEMPT mark, the course the
   *  Curriculum map lists, and the students */
  placed?: string;
  column?: string;
  listed?: string;
  students?: string[];
  options: SheetOption[];
  /** changes when the cells (or the students) behind the question change: an earlier answer is then asked again */
  fingerprint: string;
}
export interface SheetAnswer {
  questionId: string;
  kind: SheetQuestionKind;
  fingerprint: string;
  answer: string;
  decidedBy: string;
  decidedAt: string;
}
export interface SheetSync {
  kept: number;
  reopened: number;
  dropped: number;
  at: string;
}
export interface SheetState {
  questions: SheetQuestion[];
  answers: SheetAnswer[];
  lastSync?: SheetSync | null;
}

export const MAX_SHEET_QUESTIONS = 1000;
export const MAX_STUDENTS_PER_QUESTION = 500;
export const MAX_SHEET_OPTIONS = 8;
export const TOO_MANY_SHEET_QUESTIONS = "More than 1,000 cells need an answer. Fix the Master sheet first, then convert again.";
export const EMPTY_SHEET: SheetState = { questions: [], answers: [], lastSync: null };
/** 2026-11-22 (review of PR 170): the questions are ONE Firestore document (terms/{t}/choices/sheet), and a document
 *  holds at most 1 MiB. Each sync request is under 1 MB, but the Convert's cell questions and the check's Curriculum
 *  map questions are sent apart and kept side by side, so two requests could add up to more, and the write failed with
 *  Firestore's INVALID_ARGUMENT. The list is sized by Firestore's rules (firestore-size.ts); 1 KiB of the document is
 *  left for its other fields (its path, who synced it and when, the last sync's counts, or the term a copy came from:
 *  under 600 bytes), so a list that fits here also fits when a new term copies it (store.ts createTerm). */
export const MAX_SHEET_BYTES = FIRESTORE_DOC_LIMIT - 1024;

const OPTION_ID = /^(exempt|not_listed|sheet|map|takes:\d{2}-\d{3}|instead:\d{2}-\d{3}:\d{2}-\d{3})$/;
const KINDS = new Set<SheetQuestionKind>(["unreadable", "disagree", "map"]);
const READS = new Set(["exempt", "placement", "unreadable"]);

/** FNV-1a (32 bits) over the text's UTF-16 code units, as 8 hex digits. scripts/live_setb.py _fnv1a is the same. */
export function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** A lone half of a surrogate pair (half of an emoji), which Firestore refuses to store. LONE_HALVES finds every one. */
const LONE_HALF = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const LONE_HALVES = new RegExp(LONE_HALF.source, "g");
/** The text has a lone half of a surrogate pair. */
export const hasLoneHalf = (text: string): boolean => LONE_HALF.test(text);
/** `text` cut to at most `max` UTF-16 units, before a character and never inside one, with any lone half it came with
 *  dropped. 2026-11-22 (review of PR 170): a cut by unit could land inside an emoji and keep half of it, a lone
 *  surrogate Firestore refuses, so the sync answered a raw 500 ("ABCDEFG😀" as an 8-letter section). */
export function cutText(text: string, max: number): string {
  const whole = text.replace(LONE_HALVES, "");
  let end = Math.min(max, whole.length);
  // `whole` holds whole pairs only, so a high half before the cut is the first half of a pair the cut would split
  if (end > 0 && end < whole.length && /[\uD800-\uDBFF]/.test(whole[end - 1])) end--;
  return whole.slice(0, end);
}
const s = (v: unknown, max: number): string => (typeof v === "string" ? cutText(v, max) : "");
const pick = (o: Record<string, unknown>, camel: string, snake: string): unknown => (o[camel] !== undefined ? o[camel] : o[snake]);

/** The questions of a Convert answer (`sheet_questions`, snake or camel case), in the shape the page keeps. With
 *  `keepText` the cells keep their text (the page shows it); without, it is dropped (what is sent to the server). */
export function fromConvert(raw: unknown, keepText = false): SheetQuestion[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((x): SheetQuestion[] => {
    if (!x || typeof x !== "object") return [];
    const o = x as Record<string, unknown>;
    const kind = o.kind;
    if (kind !== "unreadable" && kind !== "disagree") return [];
    const cells = (Array.isArray(o.cells) ? o.cells : []).map((c): SheetCell => {
      const q = (c ?? {}) as Record<string, unknown>;
      return {
        sheet: s(q.sheet, 60),
        row: Number(q.row) || 0,
        course: s(q.course, 6),
        read: (READS.has(String(q.read)) ? q.read : "unreadable") as SheetCell["read"],
        value: s(q.value, 6),
        section: s(q.section, 8),
        why: s(q.why, 20),
        named: s(q.named, 40),
        ...(keepText && typeof q.text === "string" ? { text: cutText(q.text, 60) } : {}),
      };
    });
    return [{
      id: s(o.id, 160),
      kind,
      andrewId: s(pick(o, "andrewId", "andrew_id"), 64),
      courses: Array.isArray(o.courses) ? o.courses.filter(isCourseNumber) : [],
      label: s(o.label, 120),
      cells,
      options: (Array.isArray(o.options) ? o.options : []).map((p) => {
        const q = (p ?? {}) as Record<string, unknown>;
        return { id: s(q.id, 40), label: s(q.label, 120) };
      }),
      fingerprint: s(o.fingerprint, 16),
    }];
  });
}

/** The words of a map question's two options. */
function mapOptions(placed: string, listed: string): SheetOption[] {
  return placed === "EXEMPT"
    ? [{ id: "sheet", label: `They are exempt from ${listed} too` }, { id: "map", label: `They take ${listed}` }]
    : [{ id: "sheet", label: `They take ${placed} instead of ${listed}` }, { id: "map", label: `They take ${listed}. The ${placed} placements are not used.` }];
}

type ImpactRow = Pick<PlacementImpactRow, "andrewId" | "program" | "options" | "placed" | "listed" | "differs"> & { column?: string };

/** One question per program, placed course (or EXEMPT with its column) and listed course, from validate's
 *  placement_impact rows that differ with exactly one listed course. A row whose program lists none of the set stays a
 *  note on Upload ("Placements the build does not use"). `programTitles` names a program in the label when known.
 *  scripts/live_setb.py map_questions is the same. */
export function mapQuestions(rows: readonly ImpactRow[] | null | undefined, programTitles: Record<string, string> = {}): SheetQuestion[] {
  const by = new Map<string, SheetQuestion>();
  for (const r of rows ?? []) {
    if (!r.differs || r.listed.length !== 1) continue;
    const column = r.column ?? "";
    const part = r.placed === "EXEMPT" ? `EXEMPT:${column}` : r.placed;
    const id = `map|${r.program}|${part}|${r.listed[0]}`;
    let q = by.get(id);
    if (!q) {
      q = {
        id, kind: "map", program: r.program, courses: [...r.options],
        label: programTitles[r.program] || r.program,
        placed: r.placed, column, listed: r.listed[0], students: [],
        options: mapOptions(r.placed, r.listed[0]), fingerprint: "",
      };
      by.set(id, q);
    }
    if (!q.students!.includes(r.andrewId)) q.students!.push(r.andrewId);
  }
  return [...by.keys()].sort().map((id) => {
    const q = by.get(id)!;
    q.students!.sort();
    q.fingerprint = fnv1a(q.students!.join("\n"));
    return q;
  });
}

/** The map questions of a list, as "id fingerprint" lines in id order: two lists with the same signature need no sync. */
export function mapSignature(questions: readonly SheetQuestion[] | null | undefined): string {
  return (questions ?? []).filter((q) => q.kind === "map").map((q) => `${q.id} ${q.fingerprint}`).sort().join("\n");
}

/** The server's sanity check of the questions a Convert sent (it stores only what passes; cell text never). Null when
 *  anything is off. A list longer than MAX_SHEET_QUESTIONS is refused by the caller with TOO_MANY_SHEET_QUESTIONS.
 *  Its short texts are cut by cutText, so none ends in half an emoji; a lone half in a text is dropped, and one in what
 *  names a question, a student or a program refuses the list (Firestore would refuse it with a raw error). */
export function cleanSheetQuestions(raw: unknown): SheetQuestion[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_SHEET_QUESTIONS) return null;
  const out: SheetQuestion[] = [];
  const seen = new Set<string>();
  for (const x of raw) {
    if (!x || typeof x !== "object") return null;
    const o = x as Record<string, unknown>;
    const kind = o.kind as SheetQuestionKind;
    if (!KINDS.has(kind) || typeof o.id !== "string" || !o.id || o.id.length > 160 || hasLoneHalf(o.id) || seen.has(o.id)) return null;
    seen.add(o.id);
    if (!Array.isArray(o.courses) || o.courses.length > 12 || !o.courses.every(isCourseNumber)) return null;
    if (typeof o.fingerprint !== "string" || !/^[0-9a-f]{8,16}$/.test(o.fingerprint)) return null;
    if (!Array.isArray(o.options) || !o.options.length || o.options.length > MAX_SHEET_OPTIONS) return null;
    const options: SheetOption[] = [];
    for (const p of o.options) {
      const q = (p ?? {}) as Record<string, unknown>;
      if (typeof q.id !== "string" || !OPTION_ID.test(q.id) || options.some((e) => e.id === q.id)) return null;
      if (q.id.split(":").slice(1).some((c) => !isCourseNumber(c))) return null;
      options.push({ id: q.id, label: s(q.label, 120) });
    }
    const q: SheetQuestion = { id: o.id, kind, courses: [...(o.courses as string[])], label: s(o.label, 120), options, fingerprint: o.fingerprint };
    if (kind === "map") {
      const students = o.students;
      if (typeof o.program !== "string" || !o.program || o.program.length > 40 || hasLoneHalf(o.program)) return null;
      if (!(o.placed === "EXEMPT" || isCourseNumber(o.placed)) || !isCourseNumber(o.listed)) return null;
      if (o.column !== undefined && o.column !== "" && !isCourseNumber(o.column)) return null;
      if (!Array.isArray(students) || !students.length || students.length > MAX_STUDENTS_PER_QUESTION) return null;
      if (!students.every((a) => typeof a === "string" && a.length > 0 && a.length <= 64 && !hasLoneHalf(a))) return null;
      if (options.some((p) => p.id !== "sheet" && p.id !== "map")) return null;
      Object.assign(q, { program: o.program, placed: o.placed, listed: o.listed, column: (o.column as string) ?? "", students: [...(students as string[])] });
    } else {
      if (typeof o.andrewId !== "string" || !o.andrewId || o.andrewId.length > 64 || hasLoneHalf(o.andrewId)) return null;
      if (options.some((p) => p.id === "sheet" || p.id === "map")) return null;
      const cells = o.cells;
      if (!Array.isArray(cells) || !cells.length || cells.length > 12) return null;
      const clean: SheetCell[] = [];
      for (const c of cells) {
        const e = (c ?? {}) as Record<string, unknown>;
        if (typeof e.text === "string" && e.text) return null; // the cell's text is never stored
        if (!READS.has(String(e.read)) || !Number.isInteger(e.row) || (e.row as number) < 1 || (e.row as number) > 1e6) return null;
        if (e.course !== "" && !isCourseNumber(e.course)) return null;
        if (!(e.value === "" || e.value === "EXEMPT" || isCourseNumber(e.value))) return null;
        clean.push({
          sheet: s(e.sheet, 60), row: e.row as number, course: e.course as string, read: e.read as SheetCell["read"],
          value: e.value as string, section: s(e.section, 8), why: s(e.why, 20), named: s(e.named, 40),
        });
      }
      Object.assign(q, { andrewId: o.andrewId, cells: clean });
    }
    out.push(q);
  }
  return out;
}

/** The stored size of a list of questions, by Firestore's rules (firestore-size.ts). */
export const sheetBytes = (questions: readonly SheetQuestion[]): number => firestoreValueSize(questions);

/** "520 questions about exemptions sheet cells and 380 Curriculum map questions" ("" for none). */
function questionCount(questions: readonly SheetQuestion[]): string {
  const cells = questions.filter((q) => q.kind !== "map").length;
  const maps = questions.length - cells;
  const words = [];
  if (cells) words.push(`${cells.toLocaleString("en-US")} question${cells === 1 ? "" : "s"} about exemptions sheet cells`);
  if (maps) words.push(`${maps.toLocaleString("en-US")} Curriculum map question${maps === 1 ? "" : "s"}`);
  return words.join(" and ");
}

/** The sentence a sync is refused with when the list it would store does not fit its document (MAX_SHEET_BYTES), ""
 *  when it fits. `questions`: the list it would store (the questions of the other kinds it keeps, then the ones sent);
 *  `kinds`: the kinds it replaces. Nothing is dropped to make a list fit: it is stored whole or not at all. */
export function sheetTooLarge(questions: readonly SheetQuestion[], kinds: readonly SheetQuestionKind[]): string {
  if (sheetBytes(questions) <= MAX_SHEET_BYTES) return "";
  const sent = questionCount(questions.filter((q) => kinds.includes(q.kind)));
  const kept = questionCount(questions.filter((q) => !kinds.includes(q.kind)));
  const are = questions.length === 1 ? "is" : "are";
  const what = sent && kept
    ? `The ${sent} and the ${kept} already saved are too large to save together.`
    : sent ? `The ${sent} ${are} too large to save.` : `The ${kept} already saved ${are} too large to save again.`;
  return `${what} The questions saved before stay as they are. Fix the Master sheet or the Curriculum map so fewer questions come up, then convert again.`;
}

/** An answer still applies when the question's cells (or students) are the same and the answer is one of its options. */
export function answerApplies(q: SheetQuestion, a: SheetAnswer | undefined): boolean {
  return !!a && a.fingerprint === q.fingerprint && q.options.some((o) => o.id === a.answer);
}

export const answerFor = (answers: readonly SheetAnswer[], id: string) => answers.find((a) => a.questionId === id);

/** Questions that still need an answer. */
export function pendingSheet(questions: readonly SheetQuestion[], answers: readonly SheetAnswer[]): SheetQuestion[] {
  return questions.filter((q) => !answerApplies(q, answerFor(answers, q.id)));
}

/** Questions with an earlier answer that no longer applies (the cells changed since, or the option is gone). */
export function reopenedSheet(questions: readonly SheetQuestion[], answers: readonly SheetAnswer[]): SheetQuestion[] {
  return questions.filter((q) => {
    const a = answerFor(answers, q.id);
    return !!a && !answerApplies(q, a);
  });
}

/** Review (2026-11-21): the note under a question whose "exempt" answer names one course of a requirement of several
 *  courses ("Exempt from 90-707"): what then happens to the student is the cell's saved answer on the Build page. ""
 *  for any other question, and (with the dataset known) for a student whose program has no multi-course cell of that
 *  requirement: MS-DA and HCA list 90-777 alone, so "exempt" means no course from it and nothing is asked. */
export function exemptOptionNote(q: Pick<SheetQuestion, "kind" | "courses" | "label" | "options" | "andrewId">, ds?: Dataset | null): string {
  if (q.kind === "map" || q.courses.length < 2 || !q.options.some((o) => o.id === "exempt")) return "";
  if (ds && !programCellOf(ds, q.andrewId ?? "", q.courses)) return "";
  return `An exemption names one course of ${q.label}. Whether the student then takes another of its courses is that requirement's answer on the Build page (2. Policies).`;
}

/** Review (2026-11-21): the words of the "exempt" answer as Upload shows them. The convert names the course it marks
 *  ("Exempt from 90-711"), but for a student whose program lists ONE course of the requirement (onlyListed: MS-DA and
 *  HCA list 90-777 of Statistics) "exempt" also waives that course (applySheetAnswers), so the answer keeps the
 *  requirement's name ("Exempt from Statistics"). Without the dataset, the convert's words. */
export function exemptOptionLabel(q: Pick<SheetQuestion, "kind" | "courses" | "label" | "andrewId">, label: string, ds?: Dataset | null): string {
  if (!ds || q.kind === "map" || !q.andrewId || q.courses.length < 2 || !onlyListed(ds, q.andrewId, q.courses)) return label;
  return `Exempt from ${q.label}`;
}

/** Whether the student's program has its own multi-course either-or cell holding a course of `courses` (a group of the
 *  program, groupsFor): only then does the Build page's saved answer for that cell decide what an exemption means. */
function programCellOf(ds: Dataset, aid: string, courses: readonly string[]): boolean {
  const program = ds.students.find((st) => st.andrewId === aid)?.program;
  return program !== undefined && groupsFor(ds, program).some((g) => g.courses.length >= 2 && g.courses.some((c) => courses.includes(c)));
}

export function sheetPendingHeadline(n: number): string {
  return `${n} question${n === 1 ? " about the exemptions sheet needs" : "s about the exemptions sheet need"} you before building`;
}

/** The course an "exempt" answer marks: the course of the cell that says exempt (in a disagreement it may not be the
 *  first cell; review, 2026-11-21: the course it names, as school_bundle.mark_course files it, so "Exempt from 90-707"
 *  on the 90711 tab marks 90-707), else the first cell's course, else the requirement's first course. */
function exemptCourse(q: SheetQuestion): string {
  const ex = q.cells?.find((c) => c.read === "exempt" && (c.named || c.course));
  return (ex ? ex.named || ex.course : "") || q.cells?.find((c) => c.course)?.course || q.courses[0] || "";
}

/** The one course of the question's set the student's program lists, when it lists exactly one and no group of the
 *  program holds it (MS-DA lists 90-777 of the statistics set); "" otherwise. The build requires that course whatever
 *  the other columns say, so an answer must be written against it too. scripts/live_setb.py _only_listed is the same. */
function onlyListed(ds: Dataset, aid: string, courses: readonly string[]): string {
  const program = ds.students.find((st) => st.andrewId === aid)?.program;
  if (program === undefined) return "";
  const cores = new Set(ds.programs.find((p) => p.name === program)?.coreCourses ?? []);
  const listed = courses.filter((c) => cores.has(c));
  if (listed.length !== 1 || groupsFor(ds, program).some((g) => g.courses.includes(listed[0]))) return "";
  return listed[0];
}

/**
 * The dataset with Erin's answers written in as Master marks (a structuredClone), or the SAME object when no answer
 * applies. "exempt" marks the exempt cell's course EXEMPT and lists the exemption; "takes:C" writes course_C = C;
 * "instead:A:B" writes course_A = B; "not_listed" writes nothing. When the student's program lists one course L of
 * the set (onlyListed: MS-DA and 90-777), the answer is written against L too, so the build follows it: "exempt" also
 * marks L EXEMPT (a waiver gives no course from the set), and a course B of the set other than L ("takes:B",
 * "instead:A:B") also writes course_L = B (B replaces L). A map question: "sheet" writes course_<listed> =
 * placed for each student (EXEMPT: the listed course is exempt too), "map" writes course_<placed> = listed (nothing for
 * an EXEMPT row). Applied before the program picks (build-choices.ts datasetForBuild), so a pick never reaches an
 * answered student (choices.ts settledOnFile). scripts/live_setb.py apply_sheet_answers is the same.
 */
export function applySheetAnswers(ds: Dataset, sheet: Pick<SheetState, "questions" | "answers"> | null | undefined): Dataset {
  const live = (sheet?.questions ?? []).flatMap((q) => {
    const a = answerFor(sheet?.answers ?? [], q.id);
    return answerApplies(q, a) && a!.answer !== "not_listed" ? [{ q, answer: a!.answer }] : [];
  });
  if (!live.length) return ds;
  const out: Dataset = structuredClone(ds);
  out.placements ??= {};
  const mark = (aid: string, course: string, value: string) => {
    if (!course) return;
    (out.placements![aid] ??= {})[`${COURSE_MARK}${course}`] = value;
    if (value === "EXEMPT") {
      const mine = (out.exemptions[aid] ??= []);
      if (!mine.includes(course)) mine.push(course);
    }
  };
  for (const { q, answer } of live) {
    if (q.kind === "map") {
      for (const aid of q.students ?? []) {
        if (answer === "sheet") mark(aid, q.listed!, q.placed === "EXEMPT" ? "EXEMPT" : q.placed!);
        else if (q.placed !== "EXEMPT") mark(aid, q.placed!, q.listed!);
      }
      continue;
    }
    const aid = q.andrewId!;
    const only = onlyListed(ds, aid, q.courses);
    if (answer === "exempt") {
      const col = exemptCourse(q);
      mark(aid, col, "EXEMPT");
      if (only && only !== col) mark(aid, only, "EXEMPT");
    } else if (answer.startsWith("takes:")) {
      const c = answer.slice("takes:".length);
      mark(aid, c, c);
      if (only && c !== only) mark(aid, only, c);
    } else if (answer.startsWith("instead:")) {
      const [, col, c] = answer.split(":");
      mark(aid, col, c);
      if (only && c !== only && col !== only && q.courses.includes(c)) mark(aid, only, c);
    }
  }
  return out;
}

// ---------- words the panel shows ----------
const WHY: Record<string, string> = {
  words: "The cell has words we cannot read as Exempt or a course.",
  two_courses: "The cell names two courses.",
  question: "The cell has a question mark.",
  blank: "The student is listed on this tab, but the cell is blank.",
  section_like: "The cell has Exempt and what looks like a section.",
  no_course: "The tab is named for no course, so we cannot tell which requirement this exemption is for. Name the tab for its course, for example 90711 exemptions.",
};

/** Why one cell is a question, in plain words. */
export function cellReason(c: Pick<SheetCell, "why" | "named" | "course">): string {
  if (c.why === "other_course") return `The cell says exempt from ${c.named}, which is not part of ${c.course}'s requirement.`;
  return WHY[c.why] ?? WHY.words;
}

/** A tab's name as Upload says it. */
export const sheetName = (sheet: string): string => (sheet === "Students" ? "the Students tab" : sheet);

/** What one readable cell says, in plain words ("exempt", "takes 90-711"). */
export function cellSays(c: Pick<SheetCell, "read" | "value"> & Partial<Pick<SheetCell, "named" | "course">>): string {
  // review (2026-11-21): an exempt cell that names another course of the cell is an exemption from that course
  if (c.read === "exempt") return c.named && c.named !== c.course ? `exempt from ${c.named}` : "exempt";
  if (c.read === "placement") return `takes ${c.value}`;
  return "something we could not read";
}

/** Groups longer than this fold their rows by tab and reason (the panel stays short). */
export const FOLD_AFTER = 10;

export interface SheetFold {
  key: string;
  /** "90711 exemptions: 110 cells. The student is listed on this tab, but the cell is blank." */
  title: string;
  rows: SheetQuestion[];
}

/** One group's pending rows folded by tab and reason: an unreadable row by its first unreadable cell's tab and
 *  reason, a disagreement by its tabs, a map question by its program. Kept in the order first seen. */
export function foldSheetRows(rows: readonly SheetQuestion[]): SheetFold[] {
  const by = new Map<string, { head: string; reason: string; rows: SheetQuestion[] }>();
  for (const q of rows) {
    let head = q.program ?? "";
    let reason = "";
    if (q.kind === "disagree") {
      const tabs = [...new Set((q.cells ?? []).filter((c) => c.read !== "unreadable").map((c) => sheetName(c.sheet)))];
      head = tabs.length > 1 ? tabs.join(" and ") : `${tabs[0] ?? ""}, two rows`;
    } else if (q.kind === "unreadable") {
      const c = (q.cells ?? []).find((x) => x.read === "unreadable") ?? q.cells?.[0];
      head = c ? sheetName(c.sheet) : "";
      reason = c ? cellReason(c) : "";
    }
    const key = JSON.stringify([q.kind, head, reason]);
    const f = by.get(key) ?? { head, reason, rows: [] };
    f.rows.push(q);
    by.set(key, f);
  }
  return [...by.entries()].map(([key, { head, reason, rows: mine }]) => {
    const n = mine.length;
    const what = reason ? `${n} cell${n === 1 ? "" : "s"}. ${reason}` : `${n} question${n === 1 ? "" : "s"}`;
    return { key, title: `${head.charAt(0).toUpperCase()}${head.slice(1)}: ${what}`, rows: mine };
  });
}

/** The words of an answer, for an answered row. */
export function answerLabel(q: SheetQuestion, answer: string): string {
  return q.options.find((o) => o.id === answer)?.label ?? answer;
}

/** A question id in plain words, for History: "x00000005, 90-707 or 90-711" or "MS-DA: 90-711 against 90-777". */
export function questionWords(id: string): string {
  const parts = String(id ?? "").split("|");
  if (parts[0] === "map" && parts.length === 4) {
    const placed = parts[2].startsWith("EXEMPT:") ? `Exempt under ${parts[2].slice("EXEMPT:".length)}` : parts[2];
    return `${parts[1]}: ${placed} against ${parts[3]}`;
  }
  if (parts.length !== 2) return String(id ?? "");
  const [aid, req] = parts;
  if (req.startsWith("sheet:")) return `${aid}, ${req.slice("sheet:".length)}`;
  return `${aid}, ${req.split("+").join(" or ")}`;
}

/** An answer id in plain words, for History ("takes 90-707 instead of 90-711", "the placed course"). */
export function answerWords(id: string, answer: string): string {
  const a = String(answer ?? "");
  if (a === "exempt") return "exempt";
  if (a === "not_listed") return "not on the sheet";
  if (a.startsWith("takes:")) return `takes ${a.slice("takes:".length)}`;
  if (a.startsWith("instead:")) {
    const [, col, c] = a.split(":");
    return `takes ${c} instead of ${col}`;
  }
  const parts = String(id ?? "").split("|");
  if (parts[0] === "map" && parts.length === 4 && (a === "sheet" || a === "map")) {
    if (a === "map") return `the listed course (${parts[3]})`;
    return parts[2].startsWith("EXEMPT:") ? `exempt from ${parts[3]} too` : `the placed course (${parts[2]})`;
  }
  return a;
}

