// "Course A or course B" choices from Convert. 2026-11-20 (the owner): a cell with no override takes its FIRST course;
// Erin's pick is an optional override, and nothing is picked for her. 2026-11-21 (the owner, "Stop applying them"): a
// pick saved under the retired blocking "which default" question carries no override mark (ChoiceDecision.override) and
// is never applied; Upload shows it as no longer applied. Review (2026-11-21, round 4): "its first course" holds for a
// choice the program's curriculum lists (a cell). One found on the Conflict Sheets only gives what choiceDefault says,
// and every sentence a page shows about a choice with no pick is worded from it. Pure (no Firebase): safe for
// node:test, the browser and the server.
import type { SheetState } from "./sheet-questions";
import type { Dataset } from "./types";

/** The camelCase form the old wire format gave a snake_case placement-group id (same rule as wire-keys.ts). */
const camelOf = (k: string) => (/^[a-z][a-z0-9_]*$/.test(k) ? k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase()) : k);

export interface ChoiceSource {
  file: string; // "Curriculum map" | "Conflict Sheets" | CURRICULUM_ON_FILE (a choice kept from an earlier map)
  sheet: string;
  rows: number[]; // 1-based, header = 1
  label: string;
}
export interface ChoiceOption {
  course: string;
  title: string;
  /** false = no section of this course this term (set by Convert); undefined = not known. */
  available?: boolean;
}
export interface ChoiceItem {
  id: string; // "PROGRAM|90-819+95-888": stable across converts
  program: string;
  courses: string[];
  options: ChoiceOption[];
  sources: ChoiceSource[];
}
export interface ChoiceDecision {
  itemId: string;
  program: string;
  courses: string[];
  /** One of the courses, FILL_BY_SEATS ("either, fill by seats") or NEITHER ("no option is offered this term"). */
  pick: string;
  decidedBy: string;
  decidedAt: string;
  /** "item": picked for this one program; "same": one pick applied to every program with the same choice. */
  scope: "item" | "same";
  /** 2026-11-21 (the owner): true on a pick saved through the optional override. Only the server's save path sets it
   *  (store.ts setChoices; never read from a request). A decision without it was saved under the retired blocking
   *  "which default" question: it is kept and shown on Upload as no longer applied, its choice is built as if nothing
   *  was picked (choiceDefault) unless Erin picks again, and no build applies it. The mark alone decides, never a date. */
  override?: true;
}
export interface ChoiceSync {
  kept: number; // earlier overrides that still apply
  dropped: number; // picks whose choice is gone from the files
  reopened: number; // overrides whose option lost its sections: built as if nothing was picked unless Erin picks again
  /** 2026-11-21: picks saved under the retired "which default" question, kept and never applied (counted in neither
   *  `kept` nor `reopened`). Missing from a sync made before then, which counted them as kept. */
  retired?: number;
  at: string;
}
/** Where Convert found the choices: curriculum OR cells (per program and row) and Conflict Sheets OR blocks. */
export interface ChoiceOrigin {
  curriculumRows: number;
  orBlocks: number;
}
export interface ChoiceState {
  items: ChoiceItem[];
  /** The overrides (`override: true`): the only picks a build applies. */
  decisions: ChoiceDecision[];
  /** 2026-11-21: the picks saved under the retired "which default" question (no override mark), which Upload shows as
   *  no longer applied. Never in `decisions`, so no page (one loaded before this change included) applies them. Missing
   *  from an older server. */
  retired?: ChoiceDecision[];
  lastSync?: ChoiceSync | null;
  origin?: ChoiceOrigin | null;
  /** 2026-11-20: the questions about the exemptions sheet and Erin's answers (sheet-questions.ts), stored next to the
   *  choices (choices/sheet and sheet_answers). Missing from an older server. */
  sheet?: SheetState;
}

export const MAX_CHOICE_ITEMS = 200;
export const MAX_CHOICE_OPTIONS = 6;

/** The source label Convert gives a choice carried from the term's Curriculum map on file (school_bundle.py
 *  CURRICULUM_ON_FILE is the same text). */
export const CURRICULUM_ON_FILE = "Curriculum map on file";
const CURRICULUM_FILES = new Set(["Curriculum map", CURRICULUM_ON_FILE]);

/** One "course A or course B" choice the term keeps on file, as the convert takes it (`choices_on_file` on the wire). */
export interface ChoiceOnFile {
  program: string;
  courses: string[];
  label: string;
}

/**
 * 2026-11-05 (the owner's upload lifecycle rule; Codex review of PR #131): the choices the term's saved list owes to a
 * Curriculum map (this term's or, once carried, an earlier one), for a convert with no Curriculum map in the slot. The
 * cores on file list both alternatives of every such cell (validate merges them in as the fallback), so without the
 * choice the build would require both. A choice found on the Conflict Sheets alone is left out: this term's sheets
 * say it again or not. Sorted by item id, each (program, alternatives) once.
 */
export function curriculumChoicesOnFile(items: readonly ChoiceItem[]): ChoiceOnFile[] {
  const out: ChoiceOnFile[] = [];
  for (const item of [...items].sort((a, b) => a.id.localeCompare(b.id))) {
    const src = item.sources.find((s) => CURRICULUM_FILES.has(s.file));
    if (!src || item.courses.length < 2) continue;
    out.push({ program: item.program, courses: [...item.courses], label: src.label });
  }
  return out;
}
const COURSE_RE = /^\d{2}-\d{3}$/;
export const isCourseNumber = (c: unknown): c is string => typeof c === "string" && COURSE_RE.test(c);

/** Erin's "either, fill by seats": the engine places each student where a seat is (same constant as models.py). */
export const FILL_BY_SEATS = "ANY";
/** Erin's "neither": no option has sections this term; Build proceeds and the gap is recorded as a placement issue. */
export const NEITHER = "NONE";
export const isSpecialPick = (pick: string) => pick === FILL_BY_SEATS || pick === NEITHER;

export function pickLabel(pick: string): string {
  if (pick === FILL_BY_SEATS) return "Either: fill by seats";
  if (pick === NEITHER) return "Neither: no sections this term";
  return pick;
}

export const sameChoiceKey = (courses: readonly string[]) => [...courses].sort().join("+");

export const decisionFor = (decisions: readonly ChoiceDecision[], itemId: string) =>
  decisions.find((d) => d.itemId === itemId);

export const optionAvailable = (item: ChoiceItem, course: string) =>
  item.options.find((o) => o.course === course)?.available !== false;
export const availableOptions = (item: ChoiceItem) => item.courses.filter((c) => optionAvailable(item, c));

/** 2026-11-21 (the owner): a pick saved through the optional override (`override: true`, which only the server's save
 *  path writes). Every other stored pick was saved under the retired "which default" question and never applies. */
export const isOverride = (d: Pick<ChoiceDecision, "override"> | null | undefined): boolean => d?.override === true;

/** The stored picks by kind: `live`, the overrides (the only picks a build applies), and `retired`, the picks saved
 *  under the retired "which default" question (no override mark), kept and shown on Upload, never applied. Order kept. */
export function splitDecisions<T extends Pick<ChoiceDecision, "override">>(decisions: readonly T[]): { live: T[]; retired: T[] } {
  const live: T[] = [];
  const retired: T[] = [];
  for (const d of decisions) (isOverride(d) ? live : retired).push(d);
  return { live, retired };
}

/** A decision still applies when it is an override (2026-11-21: a pick saved under the old "which default" question
 *  never does) and its pick is an offered option, "either" with at least one option offered, or "neither" while none
 *  is offered. Otherwise the choice is built as if nothing was picked (choiceDefault) until Erin picks again. */
export function decisionApplies(item: ChoiceItem, d: ChoiceDecision | undefined): boolean {
  if (!d || !isOverride(d)) return false;
  if (d.pick === FILL_BY_SEATS) return availableOptions(item).length > 0;
  if (d.pick === NEITHER) return availableOptions(item).length === 0;
  return item.courses.includes(d.pick) && optionAvailable(item, d.pick);
}

/** Items with no override that applies: nothing waits on them. Each is built as choiceDefault says: its first course
 *  for a choice the program's curriculum lists. */
export function pendingItems(items: readonly ChoiceItem[], decisions: readonly ChoiceDecision[]): ChoiceItem[] {
  return items.filter((i) => !decisionApplies(i, decisionFor(decisions, i.id)));
}

/** Items with an earlier override that no longer applies (an option lost or regained its sections since the last
 *  upload). A pick saved under the old question is not one of these (retiredItems). */
export function reopenedItems(items: readonly ChoiceItem[], decisions: readonly ChoiceDecision[]): ChoiceItem[] {
  return items.filter((i) => {
    const d = decisionFor(decisions, i.id);
    return !!d && isOverride(d) && !decisionApplies(i, d);
  });
}

/** Plain words for a reopened item. `now` (choiceDefault): what the choice gives while no pick applies; left out, a
 *  choice the program's curriculum lists, which takes its first course. */
export function reopenReason(item: ChoiceItem, d: ChoiceDecision, now: ChoiceDefault = FIRST_COURSE): string {
  const used = now.kind === "first" && !now.course ? "the first course is used unless you pick again" : withoutPickWords(item.program, now, true);
  if (d.pick === NEITHER) return `${availableOptions(item).join(" / ")} now has sections this term; ${used}.`;
  if (d.pick === FILL_BY_SEATS) return "No option has sections this term any more; mark it neither or pick again.";
  return `Your earlier pick (${d.pick}) has no sections this term since the last upload; ${used}.`;
}

/** 2026-11-21 (the owner): the items whose stored pick was saved under the retired "which default" question (in
 *  `retired`, with no override mark) and that have no override in `decisions` since. A term stores one pick per item,
 *  so an override replaces it; the check on `decisions` covers a pick still saving. Each such item takes its first
 *  course. */
export function retiredItems(
  items: readonly ChoiceItem[],
  retired: readonly ChoiceDecision[] | null | undefined,
  decisions: readonly ChoiceDecision[] = [],
): ChoiceItem[] {
  return items.filter((i) => {
    const d = decisionFor(retired ?? [], i.id);
    return !!d && !isOverride(d) && !decisionFor(decisions, i.id);
  });
}

/** Review (2026-11-21): the courses of a choice its program's curriculum lists in the checked dataset; null before it
 *  is loaded. Two or more: the cell applies, so with no override it takes its first course (models.groups_for). One: a
 *  choice found on the Conflict Sheets only, and that course stays a plain core of the program. None: a choice found
 *  on the Conflict Sheets only that adds no course for the program unless an override is picked. */
export function listedCourses(ds: Partial<Pick<Dataset, "programs">> | null | undefined, item: Pick<ChoiceItem, "program" | "courses">): string[] | null {
  if (!ds?.programs) return null;
  const cores = ds.programs.find((p) => p.name === item.program)?.coreCourses ?? [];
  return item.courses.filter((c) => cores.includes(c));
}

/** Review (2026-11-21, round 4): what a choice gives its program's students in a build while no pick applies, so no
 *  page promises a first course the build does not give (models.groups_for and required_courses decide):
 *  - "first": the choice is a requirement of the program (its curriculum lists two or more of the courses), so its
 *    students take the first course. `course` is set only when that is NOT the first course the choice lists here: a
 *    Conflict Sheets OR block that joined another program's cell with the same courses in another order takes the
 *    cell's first course (school_bundle._groups_from_choices), and the sentence then names it.
 *  - "one": the curriculum lists one of the courses (`course`). It stays the program's own core; the choice adds none.
 *  - "none": the curriculum lists none of the courses, so the choice adds no course for the program.
 *  - "unknown": a choice found on the Conflict Sheets only, before the checked dataset is loaded. Nothing is promised.
 *  Before the dataset is loaded, a choice a Curriculum map lists reads "first": a map lists every course of its cell.
 *  The office's pick changes any of them (applyChoices). Whether a choice found on the Conflict Sheets only should take
 *  a first course is an open question (QUESTIONS.md, "An either-or choice that only the Conflict Sheets list"); these
 *  are the words for what a build does today. */
export type ChoiceDefault =
  | { kind: "first"; course?: string }
  | { kind: "one"; course: string }
  | { kind: "none" }
  | { kind: "unknown" };
const FIRST_COURSE: ChoiceDefault = { kind: "first" };

export function choiceDefault(
  ds: Partial<Pick<Dataset, "programs" | "placementGroups">> | null | undefined,
  item: Pick<ChoiceItem, "program" | "courses"> & Partial<Pick<ChoiceItem, "sources">>,
): ChoiceDefault {
  const listed = listedCourses(ds, item);
  if (!listed) return (item.sources ?? []).some((s) => CURRICULUM_FILES.has(s.file)) ? FIRST_COURSE : { kind: "unknown" };
  if (listed.length === 0) return { kind: "none" };
  if (listed.length === 1) return { kind: "one", course: listed[0] };
  const key = sameChoiceKey(item.courses);
  const own = (ds?.placementGroups ?? []).find((g) => sameChoiceKey(g.courses) === key && (!g.programs?.length || g.programs.includes(item.program)));
  const first = own?.courses[0];
  return first && first !== item.courses[0] ? { kind: "first", course: first } : FIRST_COURSE;
}

/** What a choice gives its students while no pick applies, as the end of a sentence (no full stop). `again`: said
 *  after an earlier pick stopped applying. */
function withoutPickWords(program: string, now: ChoiceDefault, again: boolean): string {
  const unless = again ? "unless you pick again" : "unless you pick";
  if (now.kind === "one") return `students take ${now.course}, the course ${program}'s curriculum lists, ${unless}`;
  if (now.kind === "none") return `${program}'s curriculum lists none of these courses, so this choice adds no course for ${program} ${unless}`;
  if (now.kind === "unknown") {
    return `this choice was found on the Conflict Sheets only, and what its students take ${again ? "now" : "without a pick"} shows once the term's checked data is loaded`;
  }
  if (now.course) return `students take ${now.course}, which the files list first for this requirement, ${unless}`;
  return `students take the first course ${unless}`;
}
const sentence = (words: string) => `${words.charAt(0).toUpperCase()}${words.slice(1)}.`;

/** The line on a choice with no pick whose students do NOT simply take the first course listed here ("" when they do,
 *  the usual case: a cell of the program's curriculum). Review (2026-11-21, round 4): the panel said "each takes the
 *  first course by default" over a choice found on the Conflict Sheets only, which a build gives no course for. */
export function noDefaultWords(item: Pick<ChoiceItem, "program">, now: ChoiceDefault): string {
  return now.kind === "first" && !now.course ? "" : sentence(withoutPickWords(item.program, now, false));
}

/** Plain words for an item whose stored pick was saved under the old question: what the item's students take now
 *  (`now`: choiceDefault; left out, a choice the program's curriculum lists, which takes its first course). */
export function retiredReason(d: Pick<ChoiceDecision, "pick">, item?: Pick<ChoiceItem, "program">, now: ChoiceDefault = FIRST_COURSE): string {
  const head = `Your earlier pick (${pickLabel(d.pick)}) was saved under the old "which default" question and is no longer applied`;
  const words = withoutPickWords(item?.program ?? "", item ? now : FIRST_COURSE, true);
  return !item || now.kind === "first" || now.kind === "one" ? `${head}: ${words}.` : `${head}. ${sentence(words)}`;
}

/** The line over the list when some picks were saved under the old question ("" when none). `firstCourse` false: some
 *  of those choices do not take a first course (retiredReason says what each takes instead). */
export function retiredLine(n: number, firstCourse = true): string {
  if (n <= 0) return "";
  const one = n === 1;
  const now = firstCourse ? "students take the first course unless you pick again below" : "each choice below says what its students take now, unless you pick again";
  return `${n} pick${one ? " was" : "s were"} saved under the old "which default" question, before the first course became the default. ${one ? "It is" : "They are"} no longer applied: ${now}.`;
}

export interface ChoiceGroup {
  key: string; // sameChoiceKey
  courses: string[];
  options: ChoiceItem["options"];
  items: ChoiceItem[];
}

/** Items sharing the same alternatives (e.g. "90-819 or 95-888" in three programs), so one pick can cover them all. */
export function groupSameChoice(items: readonly ChoiceItem[]): ChoiceGroup[] {
  const by = new Map<string, ChoiceGroup>();
  for (const i of items) {
    const key = sameChoiceKey(i.courses);
    const g = by.get(key) ?? { key, courses: i.courses, options: i.options, items: [] };
    g.items.push(i);
    by.set(key, g);
  }
  return [...by.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/** "Curriculum map · row 14" / "Conflict Sheets · DA tab · rows 4–5" */
export function describeSource(s: ChoiceSource): string {
  const rows = [...s.rows].sort((a, b) => a - b);
  const where = !rows.length
    ? ""
    : rows.length === 1
      ? ` · row ${rows[0]}`
      : ` · rows ${rows[0]}–${rows[rows.length - 1]}`;
  const tab = s.file === "Conflict Sheets" && s.sheet ? ` · ${s.sheet} tab` : "";
  return `${s.file}${tab}${where}`;
}

/** 2026-11-20 (the owner): an either-or cell with no office pick takes the FIRST course by default, so a choice no
 *  longer stops a build (no "which default" question). The panel shows these as optional overrides; "" when none.
 *  Review (2026-11-21, round 4): `first` counts only the choices that do take a first course (choiceDefault "first").
 *  `noDefault` are the ones a build gives none ("one", "none"), `unknown` the ones not known yet; each of those says
 *  on its own line what its students take (noDefaultWords). The title counted every choice as taking its first. */
export function pendingHeadline(first: number, noDefault = 0, unknown = 0): string {
  const parts: string[] = [];
  const part = (n: number, one: string, many: string) => {
    if (n > 0) parts.push(parts.length ? `${n} more ${n === 1 ? one : many}` : `${n} either-or course${n === 1 ? ` ${one}` : `s ${many}`}`);
  };
  part(first, "takes the first course by default", "take the first course by default");
  part(noDefault, "has no default", "have no default");
  part(unknown, "is not checked yet", "are not checked yet");
  return parts.join("; ");
}

/** How many of `items` (the choices with no pick that applies) fall under each part of pendingHeadline. */
export function pendingCounts(ds: Parameters<typeof choiceDefault>[0], items: readonly ChoiceItem[]): { first: number; noDefault: number; unknown: number } {
  const out = { first: 0, noDefault: 0, unknown: 0 };
  for (const item of items) {
    const kind = choiceDefault(ds, item).kind;
    out[kind === "first" ? "first" : kind === "unknown" ? "unknown" : "noDefault"]++;
  }
  return out;
}

/** "14 choices come from 24 curriculum row(s) and 9 Conflict Sheets OR block(s); …" ("" without the counts). */
export function originLine(items: number, origin: ChoiceOrigin | null | undefined): string {
  if (!origin || (!origin.curriculumRows && !origin.orBlocks)) return "";
  const from = [
    origin.curriculumRows ? `${origin.curriculumRows} curriculum row${origin.curriculumRows === 1 ? "" : "s"}` : "",
    origin.orBlocks ? `${origin.orBlocks} Conflict Sheets OR block${origin.orBlocks === 1 ? "" : "s"}` : "",
  ]
    .filter(Boolean)
    .join(" and ");
  return `${items} choice${items === 1 ? " comes" : "s come"} from ${from}; the same choice on several rows or in both files is listed once.`;
}

/** Keep only well-formed, bounded origin counts (the server stores what passes). */
export function cleanOrigin(raw: unknown): ChoiceOrigin | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 100_000 ? v : 0);
  const out = { curriculumRows: n(o.curriculumRows), orBlocks: n(o.orBlocks) };
  return out.curriculumRows || out.orBlocks ? out : null;
}

/**
 * A student's recorded placement for a group (the Master's exam result or EXEMPT). The engine wire format carries
 * group ids verbatim now; a dataset stored before that fix has them camel-cased ("ppm_stats" -> "ppmStats"), so
 * both spellings are read. Never written back in the camel form.
 */
export function placementOf(mine: Record<string, string> | undefined, groupId: string): string | undefined {
  if (!mine) return undefined;
  return mine[groupId] ?? mine[camelOf(groupId)];
}

/** models.COURSE_MARK (2026-11-05): one Master cell kept against its column's course ("course_90-711" -> "EXEMPT", the
 *  course itself, or a replacement course). Which choice group it settles is read per program (final-check groupState). */
export const COURSE_MARK = "course_";

/** models.Dataset.course_marks: the student's Master cells by column course. */
export function courseMarks(mine: Record<string, string> | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(mine ?? {})) {
    const value = typeof v === "string" ? v.trim() : "";
    if (k.startsWith(COURSE_MARK) && value) out.set(k.slice(COURSE_MARK.length), value);
  }
  return out;
}

/** True when the Master already settles a choice among `courses` for this student (a pick or EXEMPT on file, under the
 *  group's id or under one of its courses' columns): such a student is never asked, and a pick never overrides it. */
export function settledOnFile(mine: Record<string, string> | undefined, groupIds: Iterable<string>, courses: readonly string[]): boolean {
  if ([...groupIds].some((g) => placementOf(mine, g))) return true;
  const marks = courseMarks(mine);
  return courses.some((c) => marks.has(c));
}

// ---------- what a pick does: students affected, seats left per option ----------
export type ChoiceDatasetView = Pick<Dataset, "students" | "exemptions" | "sections"> &
  Partial<Pick<Dataset, "placements" | "placementGroups" | "programs">>;

export interface ChoiceImpact {
  /** Students of the program the pick applies to (no exam placement, no exemption for the choice). */
  affected: number;
  options: {
    course: string;
    /** capacity − seats taken elsewhere, summed over the course's sections; null = max unknown or not offered. */
    seatsLeft: number | null;
    sections: number;
  }[];
}

/** Seats left this term for one course: null when the course has no section or no known max. */
export function seatsLeftFor(sections: Dataset["sections"], course: string): { seatsLeft: number | null; sections: number } {
  const mine = sections.filter((s) => s.course === course);
  if (!mine.length || !mine.some((s) => s.capacity)) return { seatsLeft: null, sections: mine.length };
  return { seatsLeft: mine.reduce((n, s) => n + (s.capacity ? Math.max(0, s.capacity - (s.enrolled ?? 0)) : 0), 0), sections: mine.length };
}

/** The line under an option: "not offered" first (Convert already knows, before any seats are read), then
 *  "checking seats…" until the checked dataset is loaded, then the seats left. */
export function seatsLabel(n: number | null | undefined, offered: boolean, known: boolean): string {
  if (!offered) return "no sections this term";
  if (!known) return "checking seats…";
  return n === null || n === undefined ? "max unknown" : `${n} seat${n === 1 ? "" : "s"} left`;
}

/** The tooltip on a course button that is off because the course has no section this term with a meeting time. True
 *  also for a course the Conflict Sheets list only as TBA (the engine leaves that row out; nothing is invented). */
export const notOfferedTitle = (course: string): string => `No section of ${course} with a meeting time this term`;

export function choiceImpact(ds: ChoiceDatasetView | null, item: ChoiceItem): ChoiceImpact | null {
  if (!ds) return null;
  const key = sameChoiceKey(item.courses);
  const groupIds = new Set((ds.placementGroups ?? []).filter((g) => sameChoiceKey(g.courses) === key).map((g) => g.id));
  let affected = 0;
  for (const st of ds.students) {
    if (st.program !== item.program) continue;
    if ((ds.exemptions[st.andrewId] ?? []).some((c) => item.courses.includes(c))) continue;
    if (settledOnFile(ds.placements?.[st.andrewId], groupIds, item.courses)) continue;
    affected++;
  }
  return { affected, options: item.courses.map((course) => ({ course, ...seatsLeftFor(ds.sections, course) })) };
}

/** Decided choices split by whether the pick reaches anyone (round 9, QA U12): `none` holds those whose program has
 *  0 students the pick applies to, which Upload folds into one line ("14 choices affect no students") instead of 14
 *  rows of "· 0 students affected". Before the checked dataset is loaded nothing is known, so everything is `some`. */
export function splitByStudents(ds: ChoiceDatasetView | null, items: readonly ChoiceItem[]): { some: ChoiceItem[]; none: ChoiceItem[] } {
  const some: ChoiceItem[] = [];
  const none: ChoiceItem[] = [];
  for (const item of items) (ds && choiceImpact(ds, item)?.affected === 0 ? none : some).push(item);
  return { some, none };
}

/** The folded line for the decided choices nobody is left to pick for. 2026-11-06 (the Builder's live QA): "14 choices
 *  affect no students" read as a fault on a Master-seeded term, where it is the normal case: every student of those
 *  programs already has a Master letter (or an exemption) for one option, which settles the choice on file, so the
 *  pick is kept for anyone who turns up without one. The line says so. */
export const noStudentsLine = (n: number): string =>
  `${n} choice${n === 1 ? "" : "s"} reach${n === 1 ? "es" : ""} no students today: every student of ${n === 1 ? "that program" : "those programs"} already has a Master letter or an exemption for one option, which settles it; the pick stays on file for anyone who arrives without one`;

/** Programs' affected students summed for a bulk pick ("Use X for all N programs"). */
export function groupImpact(ds: ChoiceDatasetView | null, items: readonly ChoiceItem[]): { affected: number } | null {
  if (!ds) return null;
  return { affected: items.reduce((n, i) => n + (choiceImpact(ds, i)?.affected ?? 0), 0) };
}

/** The confirmation text before a pick that would need more seats than the option has left; "" when it fits. */
export function overSeatsWarning(pick: string, affected: number | null | undefined, seatsLeft: number | null | undefined): string {
  if (isSpecialPick(pick) || affected == null || seatsLeft == null || affected <= seatsLeft) return "";
  return `${pick} has ${seatsLeft} seat${seatsLeft === 1 ? "" : "s"} left this term but this pick sends ${affected} student${affected === 1 ? "" : "s"} there. The build will have to put ${affected - seatsLeft} of them over the max. Go ahead anyway? ("Either: fill by seats" spreads them over the options instead.)`;
}

/**
 * The dataset with Erin's overrides written in. A pick is the placement for every student of that program who has no
 * exam placement and no exemption for the choice, so an exam result already on file is never overridden. If the
 * program does not list the picked course as a core yet (the choice came from an OR block on the Conflict Sheets
 * only), the pick is added: it is her decision, not an invented one. "Either" and "neither" list every alternative
 * so the engine sees the group, and so does any pick for a program that lists none of the courses (review, 2026-11-21:
 * the picked course alone would be a plain core for every student, exempt and placed ones too, against the owner's
 * rule that an override never touches them). Items without an override are left alone: the cell takes its first
 * course (2026-11-20).
 * 2026-11-21 (the owner): a pick saved under the retired "which default" question (no override mark) is never written,
 * whether or not its item is still listed, so a build reads that cell as having no pick.
 */
export function applyChoices(dataset: Dataset, items: readonly ChoiceItem[], decisions: readonly ChoiceDecision[]): Dataset {
  const live = decisions.filter((d) => {
    if (!isOverride(d)) return false;
    const item = items.find((i) => i.id === d.itemId);
    return !item || decisionApplies(item, d);
  });
  if (!live.length) return dataset;
  const out: Dataset = structuredClone(dataset);
  out.placements ??= {};
  out.placementGroups ??= [];
  for (const d of live) {
    const courses = items.find((i) => i.id === d.itemId)?.courses ?? d.courses;
    const key = sameChoiceKey(courses);
    // review (2026-11-20): the program's own group with these courses first (two programs whose map cells list the
    // same courses in another order have a group each, school_bundle._groups_from_choices), so a pick never adds the
    // program to a second group of the same courses (two defaults, two courses of one requirement)
    const same = out.placementGroups.filter((g) => sameChoiceKey(g.courses) === key);
    // review (2026-11-21): never a second group for one cell. A program not yet in a group of these courses is never
    // added to one (nor given a new one) while another group of the program shares a course with them: its own map
    // cell is the requirement (school_bundle._groups_from_choices left this OR out for it, and the convert offers no
    // such choice any more). Two groups would each add a course, two courses of one cell (model rule 6), so a pick
    // saved on such a choice is not applied.
    const mine = same.find((g) => g.programs.includes(d.program));
    const overlaps = (g: (typeof out.placementGroups)[number]) =>
      sameChoiceKey(g.courses) !== key && (!g.programs.length || g.programs.includes(d.program)) && g.courses.some((c) => courses.includes(c));
    if (!mine && out.placementGroups.some(overlaps)) continue;
    let group = mine ?? same[0];
    if (!group) {
      // round 8: cut before a character, never inside an emoji (a cut by UTF-16 unit kept half of one, which the
      // dataset's upload refuses)
      group = { id: cutWhole(`choice_${d.program}_${key}`, 40), courses: [...courses], programs: [d.program] };
      out.placementGroups.push(group);
    } else if (!group.programs.includes(d.program)) {
      group.programs = [...group.programs, d.program];
    }
    const program = out.programs.find((p) => p.name === d.program);
    if (program) {
      // review (2026-11-21, the owner's rule 8: an override never touches exempt students): a program whose curriculum
      // lists none of the courses (a choice found on the Conflict Sheets only) gets every course of it, as Either and
      // Neither do, so the group applies (models.groups_for needs two listed) and the pick reaches only the students
      // written below. The picked course alone would be a plain core for everyone: exempt and placed students too.
      const listsNone = !courses.some((c) => program.coreCourses.includes(c));
      const needed = isSpecialPick(d.pick) || listsNone ? courses : [d.pick];
      for (const c of needed) if (!program.coreCourses.includes(c)) program.coreCourses = [...program.coreCourses, c];
    }
    for (const st of out.students) {
      if (st.program !== d.program) continue;
      if ((out.exemptions[st.andrewId] ?? []).some((c) => courses.includes(c))) continue;
      const mine = (out.placements[st.andrewId] ??= {});
      if (settledOnFile(mine, [group.id], courses)) continue; // an exam result or EXEMPT on file is never overridden
      mine[group.id] = d.pick;
    }
  }
  return out;
}

/** Characters as a reader sees them (Intl.Segmenter graphemes: Node 24 and every browser the app supports). */
const GRAPHEMES = typeof Intl !== "undefined" && typeof Intl.Segmenter === "function" ? new Intl.Segmenter("en", { granularity: "grapheme" }) : null;

/** `text` cut to at most `max` UTF-16 units, before a character and never inside one. Round 7 (review of PR 170): a cut
 *  inside a pair of halves (one emoji outside the BMP) kept the first half, which Firestore stores as U+FFFD. Round 9
 *  (review of round 8): the cut is at a grapheme's start, so an emoji made of several code points (a flag, a family
 *  joined with ZWJ, a skin tone, a keycap) or a letter with its accent is kept whole or left out whole, never cut. With
 *  no Intl.Segmenter (an old browser), a pair of halves is still never split. */
export function cutWhole(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 0) return "";
  // the grapheme the first unit past the cut belongs to starts at the last boundary at or before the cut
  if (GRAPHEMES) return text.slice(0, GRAPHEMES.segment(text).containing(max)?.index ?? max);
  const last = text.charCodeAt(max - 1);
  const next = text.charCodeAt(max);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff ? max - 1 : max);
}

/** Sanity check for items coming from Convert (the server stores only what passes). Its texts are cut by cutWhole, so
 *  none ends in half an emoji (the store refuses a request that holds a lone half before this reads it). */
export function cleanItems(raw: unknown): ChoiceItem[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_CHOICE_ITEMS) return null;
  const out: ChoiceItem[] = [];
  const seen = new Set<string>();
  for (const x of raw) {
    if (!x || typeof x !== "object") return null;
    const o = x as Record<string, unknown>;
    const courses = o.courses;
    if (typeof o.program !== "string" || !o.program || o.program.length > 40) return null;
    if (!Array.isArray(courses) || courses.length < 2 || courses.length > MAX_CHOICE_OPTIONS || !courses.every(isCourseNumber)) return null;
    if (new Set(courses).size !== courses.length) return null;
    const id = `${o.program}|${sameChoiceKey(courses)}`;
    if (o.id !== id || seen.has(id)) return null;
    seen.add(id);
    const given = new Map(
      (Array.isArray(o.options) ? o.options : []).flatMap((p: unknown) => {
        const q = p as { course?: unknown; title?: unknown; available?: unknown };
        return typeof q?.course === "string"
          ? [[q.course, { title: cutWhole(String(q.title ?? ""), 120), available: typeof q.available === "boolean" ? q.available : undefined }] as const]
          : [];
      }),
    );
    const sources: ChoiceSource[] = (Array.isArray(o.sources) ? o.sources : []).slice(0, 8).map((p: unknown) => {
      const q = (p ?? {}) as Record<string, unknown>;
      return {
        file: cutWhole(String(q.file ?? ""), 40),
        sheet: cutWhole(String(q.sheet ?? ""), 60),
        rows: (Array.isArray(q.rows) ? q.rows : []).filter((r): r is number => Number.isInteger(r) && r > 0 && r < 1e6).slice(0, 50),
        label: cutWhole(String(q.label ?? ""), 160),
      };
    });
    out.push({
      id,
      program: o.program,
      courses: courses as string[],
      options: (courses as string[]).map((c) => {
        const g = given.get(c);
        return { course: c, title: g?.title ?? "", ...(g?.available === undefined ? {} : { available: g.available }) };
      }),
      sources,
    });
  }
  return out;
}
