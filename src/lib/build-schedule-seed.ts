// A first build from a Master sheet whose Students tab already holds section letters (round 8, F03): those cells are
// the office's own placements, so Build keeps them as locked rows unless the switch says to re-section. Pure, so
// build-schedule-seed.test.mjs loads it without the API client.
//
// 2026-11-05 (the Builder's decision 1): a locked pair that clashes Monday to Thursday is never built as a conflict.
// A locked letter means PREFER keeping it while it is clash-free; when two of a student's locked rows meet at once,
// releaseClashes leaves the side that is easier to move to the scheduler (sideToMove; the side with a fitting
// alternate first), which places it in a section that fits the student's week or, when none fits, sends the student
// to needs-attention with the clash and the real alternates named (markReleasedUnplaced). The same rule covers a
// rebuild's head locks (releaseLockedClashes), so no build ever carries a Monday-to-Thursday clash. There is no
// "Save anyway" anywhere (the 2026-10-29 "keep Save anyway for Master-kept letters" direction is superseded).
import { fitLine, refusesCourse } from "./advisor-scope";
import { alternatesFor, alternatesLine } from "./alternates";
import { courseMarks } from "./choices";
import { exemptCourses, groupState, groupsFor, hardConflicts, replacementsOf, sectionMap, STOPPED_PREFIX } from "./final-check";
import { sectionGroupLoads } from "./over-max";
import { isChoiceGapReason, isUnmetReason } from "./problem-id";
import { describeOverlap, sideToMove } from "./problems";
import { sectionKey, type Assignment, type Dataset, type ScheduleResult, type ScheduleRow, type Unplaced, type VersionData } from "./types";

export interface MasterSeed {
  /** Convert's schedule rows (Andrew ID, course, section key). */
  rows: readonly ScheduleRow[];
}

/** The Master seed a dataset has on file (`GET …/datasets/{id}` masterSeed, stored with the upload since 2026-11-06,
 *  the Builder's live QA on Set B: the Build page and the Dashboard seed a first build from it, like Upload's own Build
 *  schedule from the convert's rows). Null when the dataset has none (an older upload, or no section cells read). */
export function masterSeedOf(meta: { masterSeed?: readonly ScheduleRow[] | null } | null | undefined): MasterSeed | null {
  const rows = meta?.masterSeed;
  return rows?.length ? { rows } : null;
}

/** One locked row that clashed with another locked row of the same student and was left to the scheduler. */
export interface ReleasedLetter {
  andrewId: string;
  course: string;
  /** the section it held (the Master sheet's letter, or the head's locked section) */
  from: string;
  /** the other side of the clash, which stays locked */
  clashWith: string;
  /** describeOverlap of the pair */
  overlap: string;
  /** another section of the course fits around the student's other locked rows (seats aside); on a row
   *  markReleasedUnplaced returns, around the rows the engine placed (the row's own alternates line names one) */
  fits: boolean;
  /** alternatesLine for the course: the sections that fit this student's week, or that none does (on a row
   *  markReleasedUnplaced returns, the line its needs-attention row ends with) */
  alternates: string;
  /** Round 9 (review, 2026-11-23), on a row markReleasedUnplaced returns: the engine never tried the course in another
   *  section, because the files give the student another course of its requirement, which the build did not place
   *  either (the engine's words say so: NOT_TRIED). releasedWarnings counts these rows apart. */
  notTried?: true;
}

/** engine.NOT_TRIED (round 9, review 2026-11-23): how the engine's row of a released lock says it never tried the course
 *  in another section (engine.released_not_tried_reason). */
export const NOT_TRIED = "was not tried in another section";

export interface SeedResult {
  /** The rows the engine starts from: the kept letters locked, the released ones unlocked (the engine re-places an
   *  unlocked row of a student in the run's scope; one outside it is kept as it was). */
  assignments: Assignment[];
  /** Rows kept as locked placements. */
  kept: number;
  /** Rows naming a section not on the courses tab (TBA or missing): left to the engine. */
  unknown: number;
  /** Rows for students not in this dataset. */
  notInDataset: number;
  /** Rows for a course the student no longer needs in the dataset the build uses: an exemption, or an exam placement
   *  or a course choice that names another option. Left out, so the seat stays free. */
  notNeeded: number;
  /** Kept rows that clashed with another kept row of the same student and were left to the scheduler. */
  released: ReleasedLetter[];
}

/** The dataset a seed is checked against: the one the build uses, with the course-choice picks applied. */
export type SeedDataset = Pick<Dataset, "students" | "sections" | "programs" | "exemptions"> &
  Partial<Pick<Dataset, "placements" | "placementGroups" | "exemptRules">>;

/** The placement groups a kept row settles for the student ("either: fill by seats" groups, one row each), or null
 *  when the student no longer needs the course: exempt from it, or a group of theirs that holds it is settled another
 *  way (EXEMPT or an exemption from one of its courses, "neither", an exam placement or a pick of another course, or
 *  "either" already met by an earlier row). The rules are the engine's (models.Dataset.required_courses). */
function settledGroups(ds: SeedDataset, andrewId: string, program: string, course: string, met: ReadonlySet<string>): string[] | null {
  // 2026-11-20: the student's mark under this letter's own course names another course (Erin answered on Upload that
  // an MS-DA student takes 90-777, not the 90-711 letter on the sheet: course_90-711 = 90-777), so the letter is not
  // needed. scripts/live_setb.py master_seed does the same.
  const mark = courseMarks(ds.placements?.[andrewId]).get(course);
  if (mark && mark.toUpperCase() !== "EXEMPT" && mark !== course) return null;
  const exempt = exemptCourses(ds, andrewId);
  if (exempt.has(course) || replacementsOf(ds, andrewId, program).has(course)) return null;
  const settles: string[] = [];
  for (const g of groupsFor(ds, program)) {
    if (!g.courses.includes(course)) continue;
    const [state, pick] = groupState(ds, andrewId, g);
    if (!state) continue; // nothing recorded for this choice: the office's letter is its placement
    if (state === "exempt" || state === "neither") return null;
    // 2026-11-20 (the owner): "either, fill by seats" and a first-only exemption ("remaining") both spread the student
    // over members; a letter for one of those members is its placement (one per group), the same as "any".
    if (state === "any" || state === "remaining") {
      const key = `${andrewId}\u0000${g.id}`;
      if (met.has(key)) return null;
      settles.push(key);
    } else if (pick !== course) return null;
  }
  return settles;
}

/** The locked placements for a first build: one row per (student, course) whose student is in the dataset, whose
 *  section is on the courses tab and whose course the student still needs in the dataset the build uses (`dataset`,
 *  with the choice picks applied). Null when there is nothing to seed or a head run exists (a rebuild keeps the head's
 *  own rows and locks; it never re-seeds). */
export function seedFromMaster(
  seed: MasterSeed | null | undefined,
  head: Pick<VersionData, "assignments"> | null | undefined,
  dataset: SeedDataset,
  inScope: ReadonlySet<string> | null = null,
): SeedResult | null {
  if (!seed || head || !seed.rows.length) return null;
  const programOf = new Map(dataset.students.map((s) => [s.andrewId, s.program]));
  const keys = new Set(dataset.sections.map(sectionKey));
  const seen = new Set<string>();
  const met = new Set<string>();
  const out: SeedResult = { assignments: [], kept: 0, unknown: 0, notInDataset: 0, notNeeded: 0, released: [] };
  for (const [andrewId, course, key] of seed.rows) {
    const program = programOf.get(andrewId);
    if (program === undefined) {
      out.notInDataset += 1;
      continue;
    }
    if (!keys.has(key) || !key.startsWith(`${course} `)) {
      out.unknown += 1;
      continue;
    }
    const pair = `${andrewId}\u0000${course}`;
    if (seen.has(pair)) continue;
    seen.add(pair);
    const settles = settledGroups(dataset, andrewId, program, course, met);
    if (!settles) {
      out.notNeeded += 1;
      continue;
    }
    for (const g of settles) met.add(g);
    out.assignments.push([andrewId, course, key, true]);
    out.kept += 1;
  }
  const released = releaseLockedClashes(out.assignments, dataset, inScope);
  out.assignments = released.assignments;
  out.released = released.released;
  out.kept -= released.released.length;
  return out;
}

/** The rows of `rows` by student, in order: what a student's alternate must fit around (releaseLockedClashes), or the
 *  rows the engine placed them in (markReleasedUnplaced). */
function rowsByStudent(rows: readonly Assignment[]): Map<string, Assignment[]> {
  const by = new Map<string, Assignment[]>();
  for (const r of rows) {
    const mine = by.get(r[0]);
    if (mine) mine.push(r);
    else by.set(r[0], [r]);
  }
  return by;
}

/** The one rule for two locked rows of one student that meet at once Monday to Thursday (a Friday overlap and two
 *  minis at one clock time are no clash: final-check hardConflicts): the side that is easier to move (sideToMove) is
 *  unlocked and left to the scheduler, unless only the other side has a section that fits around the student's other
 *  locked rows (alternatesFor `fits`; seats aside, the engine's seat rule decides). When neither side fits, the
 *  sideToMove side is still released: the scheduler may make room by moving another of the student's unlocked
 *  courses, and otherwise leaves it in needs-attention with the alternates named. One pass over the clashing pairs:
 *  releasing a row never creates a clash, so the rows still locked afterwards are pairwise clash-free. Rows already
 *  unlocked are the engine's to place and never count. Returns the rows (the released ones unlocked, same order) and
 *  what was released, in the pairs' order.
 *
 *  The locked rows are indexed by student once and the seats the alternates lines name are counted once, against the
 *  rows locked when the pass starts (a Master-seeded first build has ~16,000 rows; counting them again for every
 *  clashing pair kept the browser's main thread busy). Which side is released and whether it fits never depend on
 *  seats, so that count only sets the "; full, n / m" tail of a line. */
export function releaseLockedClashes(
  rows: readonly Assignment[],
  dataset: Pick<Dataset, "sections">,
  inScope: ReadonlySet<string> | null = null,
): { assignments: Assignment[]; released: ReleasedLetter[] } {
  const assignments = rows.map((r): Assignment => [r[0], r[1], r[2], r[3]]);
  const released: ReleasedLetter[] = [];
  // `inScope` (PR #131 review): the students the engine places. A student outside the run's programs is kept as they
  // are whatever the lock says (engine.run: keep = locked or not in scope), so releasing one of their rows would show a
  // release the engine never makes; their clashing pair stays locked and the result is refused with the program named
  // (build-schedule.ts clashingResultMessage). Null: every student is in scope.
  const locked = assignments.filter((r) => r[3] && (!inScope || inScope.has(r[0])));
  const clashes = hardConflicts(dataset, locked);
  if (!clashes.length) return { assignments, released };
  const secs = sectionMap(dataset);
  const at = new Map(assignments.map((r, i) => [r, i]));
  const lockedOf = rowsByStudent(locked); // a released row leaves its student's list: it is no longer locked
  const loads = sectionGroupLoads(dataset.sections, locked);
  for (const [aid, keyA, keyB] of clashes) {
    const mine = lockedOf.get(aid) ?? [];
    const a = mine.find((r) => r[2] === keyA);
    const b = mine.find((r) => r[2] === keyB);
    if (!a || !b) continue; // one release settles the pair
    const altsOf = (row: Assignment) => alternatesFor(dataset, mine, row[0], row[1], loads);
    let drop = sideToMove(dataset.sections, keyA, keyB) === keyA ? a : b;
    let alts = altsOf(drop);
    if (!alts.some((x) => x.fits)) {
      const other = drop === a ? b : a;
      const otherAlts = altsOf(other);
      if (otherAlts.some((x) => x.fits)) {
        drop = other;
        alts = otherAlts;
      }
    }
    const keep = drop === a ? b : a;
    mine.splice(mine.indexOf(drop), 1);
    assignments[at.get(drop)!] = [drop[0], drop[1], drop[2], false];
    released.push({
      andrewId: aid,
      course: drop[1],
      from: drop[2],
      clashWith: keep[2],
      overlap: describeOverlap(secs.get(keyA)!, secs.get(keyB)!),
      fits: alts.some((x) => x.fits),
      alternates: alternatesLine(drop[1], alts),
    });
  }
  return { assignments, released };
}

/** The rows a rebuild starts the engine from: the head's rows with its clashing locked pairs released one side at a
 *  time (releaseLockedClashes) when its locks are kept; the head's rows as they are when they are ignored (the engine
 *  re-places every row then, so nothing is released); nothing without a head. One rule for buildAndSaveRun and the Run
 *  page. */
export function releaseHeadLocks(
  head: Pick<VersionData, "assignments"> | null | undefined,
  dataset: Pick<Dataset, "sections">,
  keepLocks: boolean,
  inScope: ReadonlySet<string> | null = null,
): { assignments: Assignment[]; released: ReleasedLetter[] } {
  if (!head) return { assignments: [], released: [] };
  if (!keepLocks) return { assignments: head.assignments, released: [] };
  return releaseLockedClashes(head.assignments, dataset, inScope);
}

/** webapi.op_schedule's warning on the locks it released, after its count ("2 locked placement(s) met another locked
 *  placement of the same student at once Monday to Thursday and were left to the scheduler instead of kept: ..."). */
const ENGINE_RELEASED = "locked placement(s) met another locked placement of the same student at once Monday to Thursday";

/** The students the engine places: those of `programs` (the engine's `programs` argument; [] = every program), by
 *  andrewId; null when every student is in scope. What releaseLockedClashes and releaseHeadLocks take as `inScope`. */
function studentsInScope(dataset: Pick<Dataset, "students">, programs: readonly string[]): ReadonlySet<string> | null {
  if (!programs.length) return null;
  const set = new Set(programs);
  return new Set(dataset.students.filter((s) => set.has(s.program)).map((s) => s.andrewId));
}

/** A released row the engine could not place elsewhere is in needs-attention (never put back as a locked clash). Its
 *  reason is made to name the clash and the real alternates (the Builder's decision 1): `"{from} from the Master sheet
 *  clashed with {clashWith} ({overlap}) and was not kept; {the engine's reason}. {alternatesLine}"` (for a head's
 *  lock, "the locked {from}"). The engine's own suggested fix stays beside it. A row the engine's time limit left
 *  (final-check STOPPED_PREFIX, the engine's STOPPED_REASON) keeps that reason at the start and the clash after it
 *  (PR #131 review, Codex): finalCheck counts stopped rows by the prefix, and the Exports gate and store.patchRun
 *  must still refuse to mark such a build final.
 *
 *  2026-11-22 (review of #170): a "requirement not met" row (engine._list_unmet) states facts only and never what a
 *  person can do, so nothing is put after it: `"{from} … and was not kept; {the engine's reason}"`. The clash is a
 *  fact of this build and stays in front. The alternates line reads the student's week and the sections' times only,
 *  so on such a row it could name a section Review refuses as a second course of one requirement; and "move one of
 *  the clashing courses instead" is advice.
 *
 *  Round 8 (review, 2026-11-23): the sentence after the engine's words states facts only (advisor-scope.ts fitLine): the
 *  sections that fit, or "No other section of {course} fits this student's week." The alternates line's "move one of
 *  the clashing courses instead" named no move, and Review could refuse the one a person tried. And nothing is put
 *  after them when Review refuses the student every section of the course (refusesCourse: exempt from it, or a second
 *  course of one requirement with a course the build gave them), as on a row the engine left because they hold an
 *  alternative: the line named sections of a course Review refuses. A saved change reads the sentence again on the
 *  week it leaves (overrides.reconcile_requirements, advisor-scope.ts reconcileRequirements).
 *
 *  Mutates `result.unplaced`; returns every released row that came back unplaced and got the sentence, in `released`
 *  order, each with `fits` and `alternates` as that sentence has them. The sentence is read against the rows the
 *  engine placed, so it can differ from the release's own (read against the locked rows only). It names the sections
 *  that fit, or says that none does, and the run's warning counts the two kinds apart (releasedWarnings). */
export function markReleasedUnplaced(
  released: readonly ReleasedLetter[],
  result: Pick<ScheduleResult, "assignments" | "unplaced"> & Partial<Pick<ScheduleResult, "warnings">>,
  dataset: Dataset,
  source: "master" | "head" = "master",
): ReleasedLetter[] {
  const back: ReleasedLetter[] = [];
  // round 8: the engine released these same rows (lockedStart sends them locked) and its warnings say so in a line of
  // their own (webapi.op_schedule); the page's lines say it with each clash and its overlap (releasedWarnings), so that
  // line is not shown as well. A count that differs keeps it: the two would then not name the same rows
  const said = result.warnings?.findIndex((w) => w.startsWith(`${released.length} ${ENGINE_RELEASED}`)) ?? -1;
  if (released.length && said >= 0) result.warnings!.splice(said, 1);
  // the engine's rows by student and the seats they fill, counted once for every row that came back (the student
  // holds no row in the course, so there is no seat of theirs to give back: the same count alternatesFor would make)
  let placed: { byStudent: Map<string, Assignment[]>; loads: ReturnType<typeof sectionGroupLoads> } | null = null;
  for (const rel of released) {
    const matches = ([aid, course]: Unplaced) => aid === rel.andrewId && course === rel.course;
    const choiceGap = result.unplaced.findIndex((row) => matches(row) && isChoiceGapReason(row[2]));
    const i = choiceGap >= 0 ? choiceGap : result.unplaced.findIndex(matches);
    if (i < 0) continue;
    const [aid, course, reason] = result.unplaced[i];
    const what = source === "master" ? `${rel.from} from the Master sheet` : `the locked ${rel.from}`;
    const clash = `${what} clashed with ${rel.clashWith} (${rel.overlap}) and was not kept`;
    placed ??= { byStudent: rowsByStudent(result.assignments), loads: sectionGroupLoads(dataset.sections, result.assignments) };
    const mine = placed.byStudent.get(aid) ?? [];
    if (choiceGap >= 0 || isUnmetReason(reason) || refusesCourse(dataset, aid, course, new Set(mine.map((a) => a[1])))) {
      // the clash and the engine's facts, nothing after (the stopped reason first, so its prefix stays machine-readable)
      result.unplaced[i] = [aid, course, reason.startsWith(STOPPED_PREFIX) ? `${reason}; ${clash}` : `${clash}; ${reason}`];
      continue;
    }
    const alts = alternatesFor(dataset, mine, aid, course, placed.loads);
    const line = fitLine(course, alts);
    // the stopped reason first, so its prefix stays machine-readable; otherwise the clash, then the engine's reason
    result.unplaced[i] = [aid, course, reason.startsWith(STOPPED_PREFIX) ? `${reason}; ${clash}. ${line}` : `${clash}; ${reason}. ${line}`];
    // fits: the line names a section; round 9: notTried, the engine's words say it never tried the course
    back.push({ ...rel, fits: alts.some((x) => x.fits), alternates: line, ...(reason.includes(NOT_TRIED) ? { notTried: true as const } : {}) });
  }
  return back;
}

/** The run's warnings about the seed, in the plan's words: the counts line, then one line per release pattern
 *  (releasedWarnings). The kept rows never clash with each other (releaseLockedClashes), so there is no conflict line. */
export function seedWarnings(
  counts: Pick<SeedResult, "kept" | "unknown" | "notInDataset"> & Partial<Pick<SeedResult, "notNeeded">>,
  released: readonly ReleasedLetter[] = [],
  unplaced: readonly ReleasedLetter[] = [],
): string[] {
  const parts = [`${counts.kept} placements from the Master sheet kept as locked (the office's own placements)`];
  if (counts.unknown) parts.push(`${counts.unknown} name a section not on the courses tab (TBA or missing) and were left to the engine`);
  if (counts.notInDataset) parts.push(`${counts.notInDataset} are for students not in this dataset`);
  if (counts.notNeeded) {
    parts.push(
      `${counts.notNeeded} were not kept because the student no longer needs that course (an exemption, an exam placement or a course choice)`,
    );
  }
  return [parts.join("; "), ...releasedWarnings(released, unplaced)];
}

/** One pattern of released rows: the released section, the one that stays locked and the overlap, with its students.
 *  The clashing-letters dialog's table has one row per pattern; the run's warnings one line per pattern. */
export interface ReleasePattern {
  /** `"{from}|{clashWith}|{overlap}"` */
  id: string;
  from: string;
  clashWith: string;
  overlap: string;
  rows: ReleasedLetter[];
  /** how many of the rows have another section of the course that fits their week */
  fit: number;
}

const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The released rows grouped by (from, clashWith, overlap), larger patterns first, then by from, clashWith and
 *  overlap (code-point order, so "A 1" reads before "A 10"). Pure (tests). */
export function releasePatterns(released: readonly ReleasedLetter[]): ReleasePattern[] {
  const groups = new Map<string, ReleasePattern>();
  for (const r of released) {
    const id = `${r.from}|${r.clashWith}|${r.overlap}`;
    let g = groups.get(id);
    if (!g) {
      g = { id, from: r.from, clashWith: r.clashWith, overlap: r.overlap, rows: [], fit: 0 };
      groups.set(id, g);
    }
    g.rows.push(r);
    if (r.fits) g.fit += 1;
  }
  return [...groups.values()].sort(
    (a, b) => b.rows.length - a.rows.length || byCodePoint(a.from, b.from) || byCodePoint(a.clashWith, b.clashWith) || byCodePoint(a.overlap, b.overlap),
  );
}

/** The two ends of the needs-attention count in releasedWarnings: a row whose line names the sections that fit, and
 *  one whose line says that no other section does. */
const NAMED_TAIL = "with the sections that fit named";
const NONE_FITS_TAIL = "with no other section that fits the student's week";

/** One line per release pattern (releasePatterns' order): `"{n} students: {from} was left to the scheduler instead of
 *  locked because it clashed with {clashWith} ({overlap})"`, then, when some came back unplaced, one line that counts
 *  them by what their needs-attention row says: `"{n} released placements could not be placed in another section and
 *  are in needs attention, with the sections that fit named"` when every row names one, `"…, with no other section
 *  that fits the student's week"` when none does, and `"…: {a} with the sections that fit named, {b} with no other
 *  section that fits the student's week"` when some do. 2026-11-22 (review of #170): the line said "with the sections
 *  that fit named" also when its rows said that no other section fits (most builds that showed it).
 *  `unplaced` is what markReleasedUnplaced returns, with `fits` as each row's own line has it: every released row
 *  that came back unplaced except the "requirement not met" ones, which name no section and are never counted.
 *  Shared by a seeded first build and a rebuild whose head locks clashed. Round 9 (review, 2026-11-23): a row the
 *  engine never tried in another section (`notTried`: the files give the student another course of its requirement,
 *  which the build did not place either) is not counted there: its own line says it was not tried. Whether the build
 *  should try such a row is QUESTIONS.md question 15. */
export function releasedWarnings(released: readonly ReleasedLetter[], unplaced: readonly ReleasedLetter[] = []): string[] {
  const out = releasePatterns(released).map(({ rows: { length: n }, from, clashWith, overlap }) =>
    `${n} ${n === 1 ? "student" : "students"}: ${from} was left to the scheduler instead of locked because it clashed with ${clashWith} (${overlap})`,
  );
  const tried = unplaced.filter((r) => !r.notTried);
  if (tried.length) {
    const n = tried.length;
    const named = tried.filter((r) => r.fits).length;
    const head = `${n} released placement${n === 1 ? "" : "s"} could not be placed in another section and ${n === 1 ? "is" : "are"} in needs attention`;
    out.push(
      named === n ? `${head}, ${NAMED_TAIL}` : named === 0 ? `${head}, ${NONE_FITS_TAIL}` : `${head}: ${named} ${NAMED_TAIL}, ${n - named} ${NONE_FITS_TAIL}`,
    );
  }
  const m = unplaced.length - tried.length;
  if (m) {
    out.push(
      `${m} released placement${m === 1 ? " was" : "s were"} not tried in another section and ${m === 1 ? "is" : "are"} in needs attention: the files give ${m === 1 ? "the student" : "each student"} another course of the same requirement, which the build did not place`,
    );
  }
  return out;
}

/** The engine's own count of kept locked rows when it reports one (round 8, Stream D `kept_locked`), else ours. */
export function keptLockedCount(result: unknown, fallback: number): number {
  const n = (result as { keptLocked?: unknown } | null)?.keptLocked;
  return typeof n === "number" && Number.isFinite(n) ? n : fallback;
}

/** The build toast's tail for a seeded build. */
export const keptToastTail = (kept: number) => ` · ${kept} kept from the Master sheet`;

/** The createRun 409 when another tab saved a dataset after this page loaded (G01): the client refreshes the term
 *  and builds once more from the newer dataset. */
export const NEWER_DATASET_PREFIX = "A newer dataset was saved";
export const NEWER_DATASET_NOTE = "A newer dataset was saved; building from it.";
/** The same note when this page had Master sheet letters to keep: they were read for this page's files, not the newer
 *  upload, so the retry does not lock them. */
export const NEWER_DATASET_UNSEEDED_NOTE = `${NEWER_DATASET_NOTE} The Master sheet letters read on this page were not kept: they belong to another upload.`;

/** The Master seed one Upload build attempt may use: the first attempt only, on the dataset this page's convert made.
 *  The retry after "a newer dataset was saved" (G01) builds another upload's dataset, which these letters were not
 *  read from, so it is never seeded. (A head run never re-seeds either: seedFromMaster.) */
export const seedForAttempt = (seed: MasterSeed | null, attempt: "first" | "newer-dataset"): MasterSeed | null =>
  attempt === "first" ? seed : null;

/** The rows a build starts the engine from and what was released to get there: lockedStart, before the engine runs;
 *  lockedOutcome, after it answers. One copy of the seed-and-release steps for buildAndSaveRun (Upload, the Dashboard)
 *  and the Run page's own scheduleAndSave (it keeps its Validate-only path and its stage UI). */
export interface LockedStart {
  /** the engine's starting rows: kept letters or head locks locked, the released sides among them (round 8: still
   *  locked, so the engine releases them by the same rule and asks for each as a request of its own course) */
  assignments: Assignment[];
  released: ReleasedLetter[];
  source: "master" | "head";
  /** the head's needs-attention rows on a rebuild; none on a first build */
  unplaced: Unplaced[];
  /** the Master seed as applied; null on a rebuild or an unseeded first build */
  seeded: SeedResult | null;
}

/** A first build starts from the Master seed when there is one (F03), a rebuild from the head's rows with its locks
 *  kept or ignored (keepLocks); on either path two locked rows of one student that meet at once are not both kept: one
 *  side goes to the scheduler (the Builder's decision 1). The release covers the students the engine places (programs:
 *  the engine's argument, [] = all); everyone else is kept as they are (PR #131 review).
 *
 *  Round 8 (review, 2026-11-23): the released rows go to the engine still locked. The engine releases the same rows by
 *  the same rule (engine.kept_rows, clashing_locks_to_release: the side easier to move, or the other when only it has a
 *  section that fits) and asks for each as a request of its own course, as the contract says: placed in another
 *  section that fits, else listed. Sent unlocked, a released row was an ordinary unlocked row to the engine, which
 *  asks only for what the files require: an office-locked elective released for a clash was neither placed nor
 *  listed, and only the release's warning named it. `released` is still worked out here, for the page's question
 *  before the build (confirmReleased), its warnings and the clash in front of a row that comes back
 *  (markReleasedUnplaced). */
export function lockedStart(args: {
  seed: MasterSeed | null | undefined;
  head: VersionData | null | undefined;
  keepLocks: boolean;
  dataset: Dataset;
  programs: readonly string[];
}): LockedStart {
  const { seed, head, keepLocks, dataset, programs } = args;
  const inScope = studentsInScope(dataset, programs);
  const seeded = seedFromMaster(seed, head, dataset, inScope);
  const { assignments, released } = seeded ?? releaseHeadLocks(head, dataset, keepLocks, inScope);
  const again = new Set(released.map((r) => `${r.andrewId}\u0000${r.course}\u0000${r.from}`));
  const locked = again.size ? assignments.map((r): Assignment => (again.has(`${r[0]}\u0000${r[1]}\u0000${r[2]}`) ? [r[0], r[1], r[2], true] : r)) : assignments;
  return { assignments: locked, released, source: seeded ? "master" : "head", unplaced: seeded ? [] : head?.unplaced ?? [], seeded };
}
