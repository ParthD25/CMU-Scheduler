// The chosen workbook is never uploaded. The only copy that leaves the browser is the filed one from
// sanitizeSchoolMasterForArchive: the Students tab's IDs, programs and course cells, with names and metadata left out.
import { isExemptCell } from "./exempt-cell";
import { colLetter, openXlsx } from "./xlsx";
import { DATA_MODE_STAMP, dataModeOf, type Assignment, type DataMode, type PlacementGroup, type RunStatus, type Unplaced } from "./types";

export type SchoolMasterMark = {
  dataMode: DataMode;
  status: RunStatus;
  runNumber: number;
  versionNumber: number;
};

export type SchoolMasterContext = {
  unplaced?: Unplaced[];
  /** [] = the run covered every program. */
  runPrograms?: string[];
  /** Andrew ID → program for every student of the run's dataset: a student listed here whose program the run covers
   *  is in the run even when the run gave them no row at all. */
  studentPrograms?: Record<string, string>;
  /** Confirmed withdrawals whose old placement letters should be cleared from the original template. */
  withdrawnStudentIds?: readonly string[];
  /** Either/or groups: a student the run placed in one option has no section in the siblings, so a prefilled sibling
   *  cell is cleared (counted as "not required"), never left as a second placement. */
  placementGroups?: PlacementGroup[];
  /** Andrew ID → the courses the run's dataset (Erin's Upload answers written in) has the student exempt from
   *  (final-check.ts exemptCourses). When given, a cell that reads as exempt is a conflict only when the dataset has the
   *  student exempt from that column's own course too; otherwise (Erin answered on Upload that the student takes the
   *  course, or the cell names another course of the column's either-or cell, which "Just the named course" moves the
   *  student off) the run's section is written over the cell. Not given: every exempt-reading cell is a conflict, as
   *  before. */
  exemptCourses?: Record<string, readonly string[]>;
  /** Written to the workbook's document description ("TEST DATA · DRAFT · Run #3 v2") and its mark tab (round 8.2,
   *  masterMarkTab); a real FINAL master has neither,
   *  even when its template carried one. */
  mark?: SchoolMasterMark;
  /** Export › "Highlight what this run changed": the cells this run fills, changes or clears get a light-yellow fill
   *  on top of their own look (a FINAL master too). Off unless asked. */
  highlight?: boolean;
};

export type SchoolMasterGap = {
  message: string;
  /** Prefilled cells of students or programs outside the run, left as they were. */
  uncoveredMasterCells: number;
  extraRunPlacements: number;
  missingPrograms: string[];
  unplacedCount: number;
  /** Prefilled cells of students in the run that the run gives no section: blanked. */
  clearedCells: number;
  /** Prefilled cells the run wrote a different section into. */
  overwrittenPrefilled: number;
  /** The run does not cover every placement in the master (as opposed to only changing prefilled cells). */
  partial: boolean;
  href: string;
  hrefLabel: string;
};

export type SchoolMasterResult = {
  bytes: Uint8Array<ArrayBuffer>;
  placements: number;
  clearedCells: number;
  overwrittenPrefilled: number;
  /** Cells given the highlight (0 when not asked for). */
  highlighted: number;
  /** Why nothing was highlighted although it was asked for (no styles part, or no list of cell styles in it), else null. */
  highlightSkipped: string | null;
  /** The chosen workbook is macro-enabled (an .xlsm): so is `bytes`, so the download is saved as one (masterDownloadType). */
  macroEnabled: boolean;
  /** (round 8.2) The mark tab the download opens on ("TEST DATA · DRAFT"), else null: no mark asked for, a real FINAL
   *  master, or the tab could not be added. */
  markTab: string | null;
  /** Why a mark tab was asked for but not added (the description still says what the workbook is), else null. */
  markSkipped: string | null;
  gap: SchoolMasterGap | null;
};

const XLSX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const XLSM_CONTENT_TYPE = "application/vnd.ms-excel.sheet.macroEnabled.12";
/** The download's extension and type. The download is the chosen package with the run's cells, so a macro-enabled
 *  master (an .xlsm, which Upload accepts and files) stays one: Excel refuses to open an .xlsx whose workbook part is
 *  macro-enabled. The filed copy is rebuilt as a plain workbook (sanitizeSchoolMasterForArchive), so it is an .xlsx. */
export const masterDownloadType = (macroEnabled: boolean) =>
  macroEnabled ? { extension: ".xlsm", contentType: XLSM_CONTENT_TYPE } : { extension: ".xlsx", contentType: XLSX_CONTENT_TYPE };
/** Export's "Highlight what this run changed" before anyone ticks or unticks it, for the status the master is built
 *  with (round 8.2, the owner's decision): on for a draft or test run, so the office can check what the run changed;
 *  off for a FINAL master, so the copy that goes to the registrar is plain. Either stays switchable per download. */
export const highlightByDefault = (status: RunStatus) => status !== "final";

function normHead(h: string): string {
  return h.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}

/** Same Students layouts Upload accepts: Andrew ID + Last/First or one Name column + track. */
export function masterStudentsLayout(header: string[]): {
  id: number;
  track: number;
  last: number | null;
  first: number | null;
  name: number | null;
} {
  const find = (...names: string[]) => header.findIndex((h) => names.includes(normHead(h)));
  const id = find("andrew id", "andrewid", "andrew");
  const track = find("degree program track code", "track code", "track", "program");
  const last = find("last", "last name", "surname");
  const first = find("first", "first name", "given name");
  let name = find("student name", "full name", "legal name");
  if (name < 0) name = header.findIndex((h) => normHead(h) === "name");
  if (id < 0 || track < 0 || ((last < 0 || first < 0) && name < 0)) {
    throw new Error("Choose the school master workbook with its original Students headers.");
  }
  return { id, track, last: last < 0 ? null : last, first: first < 0 ? null : first, name: name < 0 ? null : name };
}

/** "TEST DATA · DRAFT · Run #3 v2": the parts that apply. "" for a real FINAL master, which carries no mark. */
export function masterDocDescription(mark: SchoolMasterMark | undefined): string {
  if (!mark) return "";
  const parts: string[] = [];
  const stamp = DATA_MODE_STAMP[dataModeOf(mark.dataMode)]; // round 9 (QA D4): an unknown mode carries no stamp
  if (stamp) parts.push(stamp);
  if (mark.status === "draft") parts.push("DRAFT");
  else if (mark.status === "test") parts.push("TEST RUN");
  if (!parts.length) return "";
  parts.push(`Run #${mark.runNumber} v${mark.versionNumber}`);
  return parts.join(" · ");
}

/** (round 8.2) The mark tab's name: the description without its run ("TEST DATA · DRAFT", "DRAFT", "TEST DATA"), ""
 *  when there is none. The longest, "SYNTHETIC DEMO DATA · TEST RUN", fits Excel's 31 characters. */
export function masterMarkTab(mark: SchoolMasterMark | undefined): string {
  return masterDocDescription(mark).replace(/ · Run #\d+ v\d+$/, "");
}

/** The mark tab's lines under its title (the description), in plain words: what the copy is, what data it holds, and
 *  that only the real FINAL master comes without the tab. */
export function masterMarkLines(mark: SchoolMasterMark): string[] {
  const what =
    mark.status === "draft"
      ? "This is a draft, not the final school master."
      : mark.status === "test"
        ? "This is a test run, not the final school master."
        : "This is not the real final school master.";
  const data =
    mark.dataMode === "test"
      ? ["It holds test data, not the real class."]
      : mark.dataMode === "synthetic"
        ? ["It holds made-up demo data, not the real class."]
        : [];
  return [
    what,
    ...data,
    "The Students tab has this run's sections. The scheduler adds this tab to every copy that is not the real final master and leaves it off that one.",
  ];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const STAMPS = [...new Set(Object.values(DATA_MODE_STAMP).filter(Boolean))].map(escapeRe).join("|");
/** Exactly the descriptions masterDocDescription writes: a data stamp, DRAFT or TEST RUN (one or both), then the run. */
const MARK_A1 = new RegExp(`^(?:(?:${STAMPS})(?: · (?:DRAFT|TEST RUN))?|DRAFT|TEST RUN) · Run #\\d+ v\\d+$`);
/** A tab whose A1 is such a description is an earlier export's mark tab: the next export removes it, so a FINAL made
 *  from a draft download carries none and a new draft carries exactly one. An office tab is never one. */
export const isMasterMarkA1 = (a1: string) => MARK_A1.test(a1.trim());

const sameSection = (a: string, b: string) => a.replace(/\s+/g, " ").trim().toUpperCase() === b.replace(/\s+/g, " ").trim().toUpperCase();

/** The Students header's course columns: column index → "95-703" (from "95703 Database"); identity columns excluded. */
function masterCourseColumns(header: string[], layout: ReturnType<typeof masterStudentsLayout>): Map<number, string> {
  const identity = new Set([layout.id, layout.track, layout.last, layout.first, layout.name].filter((n): n is number => n != null));
  const columns = new Map<number, string>();
  header.forEach((name, i) => {
    if (identity.has(i)) return;
    const m = /(?:^|\D)(\d{2})-?(\d{3})(?=\D|$)/.exec(name.trim());
    if (m) columns.set(i, `${m[1]}-${m[2]}`);
  });
  return columns;
}

export async function schoolMasterExport(
  bytes: Uint8Array<ArrayBuffer>,
  assignments: Assignment[],
  resolveId = async (id: string) => id,
  context: SchoolMasterContext = {},
): Promise<SchoolMasterResult> {
  const book = await openXlsx(bytes, "Students");
  const rows = book.table();
  const header = rows[0]?.cells ?? [];
  const layout = masterStudentsLayout(header);
  const columns = masterCourseColumns(header, layout);
  if (new Set(columns.values()).size !== columns.size) throw new Error("Duplicate course columns in the master workbook.");
  // The supplied school master uses "95703 A", while some working masters use just "A".
  const prefixes = new Map<number, string>();
  for (const [col, course] of columns) {
    const sample = rows.slice(1).map(r => (r.cells[col] ?? "").trim()).find(v => v && !isExemptCell(v));
    const full = sample && /^(\d{2}-?\d{3})\s+/.exec(sample);
    prefixes.set(col, full ? `${full[1]} ` : sample ? "" : `${course.replace("-", "")} `);
  }
  const schedule = new Map(assignments.map(a => [`${a[0]}\u0000${a[1]}`, a[2]]));
  const withRows = new Set<string>();
  for (const a of assignments) withRows.add(a[0]);
  for (const u of context.unplaced ?? []) withRows.add(u[0]);
  const runPrograms = context.runPrograms ?? [];
  const programCovered = (program: string) => !runPrograms.length || runPrograms.includes(program);
  const datasetProgram = new Map(Object.entries(context.studentPrograms ?? {}).map(([id, p]) => [id.trim().toLowerCase(), p]));
  const withdrawn = new Set((context.withdrawnStudentIds ?? []).map((id) => id.trim().toLowerCase()));
  const groups = context.placementGroups ?? [];
  const sets = groups.map((g) => g.courses);
  const datasetExempt = context.exemptCourses
    ? new Map(Object.entries(context.exemptCourses).map(([aid, cs]) => [aid.trim().toLowerCase(), cs]))
    : null;
  /** The run placed this student in a sibling option of the same either/or group. */
  const siblingPlaced = (id: string, program: string, course: string) =>
    groups.some(
      (g) =>
        g.courses.includes(course) &&
        (!g.programs.length || g.programs.includes(program)) &&
        g.courses.some((c) => c !== course && schedule.has(`${id}\u0000${c}`)),
    );
  const edits = new Map<string, string>();
  const clears = new Set<string>();
  /** Cells whose value this run changes: newly filled, written over with another section, or cleared. */
  const changedRefs = new Set<string>();
  const seen = new Set<string>();
  const written = new Set<string>();
  const masterPrograms = new Set<string>();
  const programsWithRunStudent = new Set<string>();
  let matched = 0;
  let uncoveredMasterCells = 0;
  let clearedCells = 0;
  let clearedWithdrawals = 0;
  let clearedSiblings = 0;
  let overwrittenPrefilled = 0;
  for (const {row, cells} of rows.slice(1)) {
    if (!cells.some(Boolean)) continue;
    const raw = (cells[layout.id] ?? "").trim().toLowerCase();
    if (!raw) throw new Error("Every student row in the template needs a unique Andrew ID.");
    const id = await resolveId(raw);
    if (seen.has(id)) throw new Error("Duplicate student ID in the master workbook.");
    seen.add(id);
    const program = (cells[layout.track] ?? "").trim();
    if (program) masterPrograms.add(program);
    const fromDataset = datasetProgram.get(id.trim().toLowerCase());
    const wasWithdrawn = fromDataset === undefined && withdrawn.has(id.trim().toLowerCase());
    // in the run: the run gave them a row, or the dataset lists them under a program the run covers
    const inRun = withRows.has(id) || (fromDataset !== undefined && programCovered(fromDataset || program));
    if (inRun && program) programsWithRunStudent.add(program);
    for (const [col, course] of columns) {
      const key = `${id}\u0000${course}`;
      const section = schedule.get(key);
      const previous = (cells[col] ?? "").trim();
      // EXEMPT, Exempted, Waived, Waiver (trailing words allowed): Upload read the cell as an exemption from this
      // column's requirement, so it is never cleared or overwritten. 2026-11-20: read by the one cell reader
      // (exempt-cell.ts readCell) against the column's course and the term's either-or sets; a cell Upload listed as
      // unreadable ("exempt from 95-813" under 95703) is other text: written over when Erin's answer gave a section
      if (isExemptCell(previous, course, sets)) {
        if (!section) continue;
        // 2026-11-20 review: the dataset's own exemptions decide; an answered "takes <course>" is not a conflict.
        // Review (2026-11-21): only an exemption from the column's own course is. An exemption from another course of
        // its either-or cell ("Exempt 90707" under 90711) no longer waives the column's course: under "Just the named
        // course" the student takes 90-711, and the run's section is written over the cell like an answered one
        const exempt = datasetExempt?.get(id.trim().toLowerCase());
        if (!exempt || exempt.includes(course)) throw new Error("A scheduled course conflicts with an EXEMPT or Waived cell in the template.");
      }
      const ref = `${colLetter(col)}${row}`;
      if (section) {
        const prefix = `${course} `;
        if (!section.startsWith(prefix)) throw new Error("Unexpected schedule section key.");
        const value = prefixes.get(col)! + section.slice(prefix.length);
        edits.set(ref, value);
        written.add(key);
        matched++;
        if (previous && !sameSection(previous, value)) overwrittenPrefilled++;
        if (!previous || !sameSection(previous, value)) changedRefs.add(ref);
      } else if (previous) {
        if (inRun || wasWithdrawn) {
          // the office's letter for a course this run gives no section: unplaced, not required, or the other option
          // of an either/or group was placed; a stale letter would read as a second placement
          clears.add(ref);
          changedRefs.add(ref);
          clearedCells++;
          if (wasWithdrawn) clearedWithdrawals++;
          if (siblingPlaced(id, fromDataset || program, course)) clearedSiblings++;
        } else {
          uncoveredMasterCells++;
        }
      }
    }
  }
  const extraRunPlacements = assignments.filter((a) => !written.has(`${a[0]}\u0000${a[1]}`)).length;
  const unplacedCount = context.unplaced?.length ?? 0;
  const missingPrograms = [...masterPrograms]
    .filter((p) => {
      if (programsWithRunStudent.has(p)) return false;
      if (runPrograms.length && !runPrograms.includes(p)) return true;
      const fromStudents = Object.entries(context.studentPrograms ?? {}).some(([, prog]) => prog === p);
      return !fromStudents;
    })
    .sort();
  if (!matched && assignments.length && extraRunPlacements === assignments.length) {
    throw new Error(
      "None of this run's student IDs appear in the master. Use a master workbook whose Andrew IDs match this run.",
    );
  }
  // A cell this run newly fills (the office's styled blank, or a cell the template lacks) takes the look of the
  // column's prefilled placements (their most common style), else the most common placement style across the course
  // columns written; never an EXEMPT or Waived cell's (red, greyed or struck-through) style. A prefilled cell the run
  // writes over keeps its own style. A template that is an earlier highlighted download (a DRAFT reused for the FINAL)
  // first gets its cells' own styles back, so its old yellow neither stays nor becomes the column's look.
  book.clearHighlights();
  book.setCells(edits, { sample: (v) => !isExemptCell(v), restyleBlanks: true });
  book.clearCells(clears);
  // "Highlight what this run changed": new, changed and cleared cells get a light-yellow fill on their own style
  const { highlighted, skipped: highlightSkipped } = context.highlight ? book.highlightCells(changedRefs) : { highlighted: 0, skipped: null };
  // always written when a mark is given: "" removes a template's old mark (a DRAFT download reused for the FINAL one).
  // Round 8.2: the same mark as a red last tab the workbook opens on, so a renamed or forwarded copy can't pass for the
  // final; an earlier export's tab goes first (found by its A1), and a real FINAL master gets none. The data tabs keep
  // their names, rows and columns (the template's formulas reference them).
  let markTab: string | null = null;
  let markSkipped: string | null = null;
  if (context.mark) {
    const description = masterDocDescription(context.mark);
    book.setDocDescription(description);
    const notice = description ? { name: masterMarkTab(context.mark), title: description, lines: masterMarkLines(context.mark) } : null;
    const tab = await book.setNoticeSheet(notice, isMasterMarkA1);
    markTab = tab.added;
    markSkipped = tab.skipped && `${tab.skipped} File › Info still says “${description}”.`;
  }
  void clearedSiblings;
  const gap = masterGap({
    matched,
    uncoveredMasterCells,
    extraRunPlacements,
    missingPrograms,
    unplacedCount,
    assignmentCount: assignments.length,
    clearedCells,
    clearedWithdrawals,
    overwrittenPrefilled,
  });
  return {
    bytes: await book.write(),
    placements: matched,
    clearedCells,
    overwrittenPrefilled,
    highlighted,
    highlightSkipped,
    macroEnabled: book.macroEnabled,
    markTab,
    markSkipped,
    gap,
  };
}

export function masterGap(input: {
  matched: number;
  uncoveredMasterCells: number;
  extraRunPlacements: number;
  missingPrograms: string[];
  unplacedCount: number;
  assignmentCount: number;
  clearedCells?: number;
  clearedWithdrawals?: number;
  overwrittenPrefilled?: number;
}): SchoolMasterGap | null {
  const { matched, uncoveredMasterCells, extraRunPlacements, missingPrograms, unplacedCount, assignmentCount } = input;
  const clearedCells = input.clearedCells ?? 0;
  const overwrittenPrefilled = input.overwrittenPrefilled ?? 0;
  const partial = !!(uncoveredMasterCells || extraRunPlacements || missingPrograms.length || unplacedCount);
  if (!partial && !clearedCells && !overwrittenPrefilled) return null;
  const parts: string[] = [];
  if (missingPrograms.length) {
    const shown = missingPrograms.slice(0, 8).join(", ");
    parts.push(`programs ${shown}${missingPrograms.length > 8 ? "…" : ""} not in this run`);
  }
  if (unplacedCount) parts.push(`${unplacedCount} request${unplacedCount === 1 ? "" : "s"} unplaced`);
  if (uncoveredMasterCells && !missingPrograms.length) {
    parts.push(`${uncoveredMasterCells} master placement${uncoveredMasterCells === 1 ? "" : "s"} this run does not cover`);
  }
  if (extraRunPlacements) {
    parts.push(`${extraRunPlacements} placement${extraRunPlacements === 1 ? "" : "s"} in this run ${extraRunPlacements === 1 ? "is" : "are"} not in the master`);
  }
  if (partial && !parts.length && !matched && assignmentCount) {
    parts.push("none of this run's student IDs match the master");
  }
  const changes: string[] = [];
  if (clearedCells) {
    changes.push(`${clearedCells} prefilled cell${clearedCells === 1 ? "" : "s"} cleared: this run has no section there ${input.clearedWithdrawals ? "(unplaced, not required, or withdrawn)" : "(unplaced or not required)"}`);
  }
  if (overwrittenPrefilled) {
    changes.push(`${overwrittenPrefilled} prefilled cell${overwrittenPrefilled === 1 ? "" : "s"} changed by this run`);
  }
  const href = unplacedCount ? "/review" : missingPrograms.length ? "/run" : "/review";
  const hrefLabel = unplacedCount
    ? "Open Review to place them"
    : missingPrograms.length
      ? "Run the remaining programs"
      : "Open Review";
  // "as-is" only when nothing changes at all: cleared prefilled cells are a change even with no placement written
  const written = matched
    ? `Download ${partial ? "still " : ""}writes the ${matched} placement${matched === 1 ? "" : "s"} this run has.`
    : clearedCells || overwrittenPrefilled
      ? "Download writes no placements from this run."
      : "Download writes the master as-is (no cells from this run matched).";
  const how =
    unplacedCount
      ? " Place remaining students in Review, then download again."
      : missingPrograms.length
        ? " Run the missing programs (or a complete school run), then download again."
        : extraRunPlacements
          ? " Use a master that includes this run's student IDs and course columns."
          : " Use a master whose Andrew IDs match this run.";
  const coverage = partial ? `This run does not cover every placement in the master (${parts.join("; ")}). ${written}${how}` : written;
  const changed = changes.length ? ` ${changes.join("; ")}.` : "";
  return {
    message: `${coverage}${changed}`,
    uncoveredMasterCells,
    extraRunPlacements,
    missingPrograms,
    unplacedCount,
    clearedCells,
    overwrittenPrefilled,
    partial,
    href,
    hrefLabel,
  };
}

/** The filed copy (Files keeps it as the record of the export): a new workbook with one tab, Students, holding cell
 *  values only. Kept: the header row, the Andrew ID (through `hash`: the term secret when the term pseudonymises), the
 *  program track and the course columns. Every other column is blank below the header (Last, First, Name, and any
 *  other column such as an email or a note). Nothing else goes: no other tab (the exemption tabs list names), no
 *  document properties (author, last modified by), comments, formulas or styles. The direct download is the original
 *  workbook with the run's cells. */
export async function sanitizeSchoolMasterForArchive(
  bytes: Uint8Array<ArrayBuffer>,
  hash: (id: string) => Promise<string>,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; pairs: [string, string][] }> {
  const book = await openXlsx(bytes, "Students", { sheetTitle: true });
  const rows = book.table();
  const header = rows[0]?.cells ?? [];
  const layout = masterStudentsLayout(header);
  const keep = new Set([layout.id, layout.track, ...masterCourseColumns(header, layout).keys()]);
  const drop = new Set<number>();
  for (const { cells } of rows) cells.forEach((_, col) => keep.has(col) || drop.add(col));
  // every other column goes whole, then its header text comes back: the data cells below it are empty
  const edits = new Map<string, string>();
  for (const col of drop) if (header[col]) edits.set(`${colLetter(col)}${rows[0].row}`, header[col]);
  const pairs: [string, string][] = [];
  for (const { row, cells } of rows.slice(1)) {
    const raw = (cells[layout.id] ?? "").trim();
    if (raw) {
      const stored = await hash(raw);
      if (stored !== raw) {
        pairs.push([stored, raw]);
        edits.set(`${colLetter(layout.id)}${row}`, stored);
      }
    }
  }
  book.dropColumns([...drop].map(colLetter));
  book.setCells(edits);
  // rebuilt from the sheet's values alone (like Upload's copy), so no other part of the original package is filed
  return { bytes: await book.writeUpload(), pairs };
}
