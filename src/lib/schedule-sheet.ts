// A past year's schedule as a sheet (plan A5, A6): pure, shared by the Upload page's Store panel and node:test. Three
// shapes give the same rows (`ScheduleRow`: Andrew ID, course, section key): the Master sheet's Students tab, which
// Convert returns (`SchoolBundleResult.schedule.rows`); a long table with one row per student and course, read with a
// column pick (`suggestScheduleMapping`, `scheduleRowsFromTable`); and S3-style rosters, one sheet per section
// (`scheduleRowsFromRosters`). The rows become the CSV the engine's `reimport` op reads (`assignmentsCsv`), so only
// IDs, course numbers and section keys leave the browser, never a name or any other column.
import { normHeader, toCsv } from "../app/(app)/upload/csv";
import type { ReimportResult, ScheduleRow } from "./types";

/** The columns `exports.import_rows` requires, in this order; `section` may be a letter or the full key. */
export const ASSIGNMENTS_HEADER = ["andrew_id", "course", "section"] as const;

/** The rows as a CSV for `reimport`, header first, in sheet order, RFC 4180 quoting (upload/csv.ts toCsv). */
export function assignmentsCsv(rows: readonly ScheduleRow[]): string {
  return toCsv([[...ASSIGNMENTS_HEADER], ...rows.map(([andrewId, course, sectionKey]) => [andrewId, course, sectionKey])]);
}

/** "<master-stem>-schedule.csv": the engine takes a CSV body only under a .csv name, and the run's reimport record
 *  keeps the name (at most 255 characters). */
export function scheduleCsvName(sourceName: string | null | undefined): string {
  const stem = (sourceName ?? "").replace(/\.[^.]+$/, "").trim().slice(0, 200);
  return `${stem || "master-sheet"}-schedule.csv`;
}

export type RejectedRow = ReimportResult["rejected"][number];
export interface RejectedGroup {
  /** The reason's leading words ("unknown section"), the grouping key. */
  reason: string;
  /** Plain words for the review card. */
  label: string;
  rows: RejectedRow[];
}

const REASONS: readonly [prefix: string, label: string][] = [
  ["unknown section", "Section not on the courses tab"],
  ["unknown student", "Student not in the Students tab"],
  ["duplicate row", "A second row for the same student and course"],
  ["conflicts with", "Time conflict"],
];

/** A reason that names the row's key first, then a fixed phrase ("95-703 A is not a section of 95-704"). */
const NOT_A_SECTION_OF = "not a section of";
const NOT_A_SECTION_OF_LABEL = "Section of another course";

/** The rows `reimport` rejected, grouped by the reason's fixed phrase, largest group first. Most of the engine's
 *  reasons name the row's own key or ID after the phrase; "KEY is not a section of COURSE" names the key first. An
 *  unknown phrase groups by its first two words. */
export function groupRejected(rejected: readonly RejectedRow[]): RejectedGroup[] {
  const groups = new Map<string, RejectedGroup>();
  for (const row of rejected) {
    const hit =
      REASONS.find(([prefix]) => row.reason.startsWith(prefix)) ??
      (row.reason.includes(` is ${NOT_A_SECTION_OF} `) ? ([NOT_A_SECTION_OF, NOT_A_SECTION_OF_LABEL] as const) : undefined);
    const reason = hit?.[0] ?? row.reason.split(/\s+/).slice(0, 2).join(" ");
    const group = groups.get(reason) ?? { reason, label: hit?.[1] ?? reason, rows: [] };
    group.rows.push(row);
    groups.set(reason, group);
  }
  return [...groups.values()].sort((a, b) => b.rows.length - a.rows.length);
}

// ---------- the other two shapes (plan A6) ----------

/** Which column of a long table holds what: indexes into the header row, null where no header matched. */
export interface ScheduleMapping {
  andrewId: number | null;
  course: number | null;
  section: number | null;
}

/** Header aliases per role, best first, compared after `normHeader` (ingest.py's rule: lower case, every run of
 *  other characters becomes "_"), so "Andrew ID", "andrew-id" and "ANDREW_ID" all match. */
export const SCHEDULE_ALIASES: Readonly<Record<keyof ScheduleMapping, readonly string[]>> = {
  andrewId: ["andrew_id", "andrewid", "andrew", "student_id", "user_id", "id"],
  course: ["course", "course_number", "course_id", "class", "course_code"],
  section: ["section", "sec", "section_key", "class_section"],
};

const firstAlias = (normalised: readonly string[], aliases: readonly string[]): number | null => {
  for (const alias of aliases) {
    const i = normalised.indexOf(alias);
    if (i >= 0) return i;
  }
  return null;
};

/** The column pick a long table's header row suggests, by alias; null for a role no header matches. */
export function suggestScheduleMapping(headers: readonly string[]): ScheduleMapping {
  const normalised = headers.map(normHeader);
  return {
    andrewId: firstAlias(normalised, SCHEDULE_ALIASES.andrewId),
    course: firstAlias(normalised, SCHEDULE_ALIASES.course),
    section: firstAlias(normalised, SCHEDULE_ALIASES.section),
  };
}

/** ingest.normalize_course: "95703" / "95-703" / "95 703" → "95-703"; other text trimmed and upper-cased. A numeric
 *  cell read as "95703.0" counts as its digits. */
export function normalizeCourse(raw: string): string {
  const text = raw.trim().toUpperCase().replace(/\.0+$/, "");
  const digits = text.replace(/\D/g, "");
  return digits.length === 5 && /^[\d\s-]+$/.test(text) ? `${digits.slice(0, 2)}-${digits.slice(2)}` : text;
}

/** ingest.normalize_andrew_id: trimmed, lower case, the part before an "@". */
export function normalizeAndrewId(raw: string): string {
  return raw.trim().toLowerCase().split("@", 1)[0] ?? "";
}

/** A full key in any spelling: "95-703 A", "95703 A", "95-703A", "95703A1". Groups: subject, number, section. */
const FULL_KEY_RE = /^(\d{2})[-\s]?(\d{3})\s*([A-Z]\d{0,2})$/;

/** `import_rows`'s rule: a section cell that already carries the course is the key (any of the spellings above,
 *  normalised to "NN-NNN X"); a bare letter or letter-and-digits ("A", "B1") is joined to the course. "" for a blank. */
export function sectionKeyFor(course: string, section: string): string {
  const s = section.trim().toUpperCase().replace(/\s+/g, " ");
  if (!s) return "";
  const m = FULL_KEY_RE.exec(s);
  if (m) return `${m[1]}-${m[2]} ${m[3]}`;
  return s.startsWith(`${course} `) ? s : `${course} ${s}`;
}

/** A long table, one row per student and course; `map` picks the three columns (all three needed). Cells are
 *  trimmed, the course normalised to NN-NNN, the section made a key by `sectionKeyFor`; a full key names the row's
 *  course too (as a "90711 A" cell in another course's column of the Master sheet does). A row with a blank in one of
 *  the three is skipped and counted, as is a later row for a (student, course) that already has one (the first wins);
 *  a row blank in all three (an empty line) is skipped without counting. */
export function scheduleRowsFromTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  map: ScheduleMapping,
): { rows: ScheduleRow[]; skipped: number } {
  const { andrewId: idCol, course: courseCol, section: sectionCol } = map;
  if (idCol === null || courseCol === null || sectionCol === null) {
    throw new Error("Pick the Andrew ID, course and section columns first.");
  }
  if (Math.min(idCol, courseCol, sectionCol) < 0 || Math.max(idCol, courseCol, sectionCol) >= headers.length) {
    throw new Error("A chosen column is not in the header row.");
  }
  const out: ScheduleRow[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const row of rows) {
    const andrewId = normalizeAndrewId(row[idCol] ?? "");
    const course = normalizeCourse(row[courseCol] ?? "");
    const section = (row[sectionCol] ?? "").trim();
    if (!andrewId && !course && !section) continue;
    if (!andrewId || !course || !section) {
      skipped++;
      continue;
    }
    const key = sectionKeyFor(course, section);
    const rowCourse = /^\d{2}-\d{3} /.test(key) ? key.slice(0, 6) : course;
    const pair = `${andrewId} ${rowCourse}`;
    if (seen.has(pair)) {
      skipped++;
      continue;
    }
    seen.add(pair);
    out.push([andrewId, rowCourse, key]);
  }
  return { rows: out, skipped };
}

/** A sheet named like a section key is that section's roster: "95-703 A", "95703A", "95-703 A1". */
export const ROSTER_SHEET_RE = /^(\d{2})-?(\d{3})\s*([A-Za-z]\d{0,2})$/;

/** The section key a roster sheet's name spells ("95703A" → "95-703 A"), or null for any other sheet. */
export function rosterSectionKey(sheetName: string): string | null {
  const m = ROSTER_SHEET_RE.exec(sheetName.trim());
  return m ? `${m[1]}-${m[2]} ${m[3].toUpperCase()}` : null;
}

export interface RosterSheet {
  name: string;
  /** The first row. */
  headers: readonly string[];
  /** The rows below it. */
  rows: readonly (readonly string[])[];
}

/** S3-style rosters: one sheet per section, named by its key. The Andrew IDs are in the column an ID alias names,
 *  else the first column; every non-blank cell of it below the header row is a student in that section, once per
 *  sheet. Every other sheet (the app's own s3_rosters.xlsx "Index" and "Cover" among them) is listed in `skipped` by
 *  name and read no further. */
export function scheduleRowsFromRosters(sheets: readonly RosterSheet[]): { rows: ScheduleRow[]; skipped: string[] } {
  const rows: ScheduleRow[] = [];
  const skipped: string[] = [];
  for (const sheet of sheets) {
    const key = rosterSectionKey(sheet.name);
    if (!key) {
      skipped.push(sheet.name);
      continue;
    }
    const course = key.slice(0, 6);
    const idCol = firstAlias(sheet.headers.map(normHeader), SCHEDULE_ALIASES.andrewId) ?? 0;
    const seen = new Set<string>();
    for (const row of sheet.rows) {
      const andrewId = normalizeAndrewId(row[idCol] ?? "");
      if (!andrewId || seen.has(andrewId)) continue;
      seen.add(andrewId);
      rows.push([andrewId, course, key]);
    }
  }
  return { rows, skipped };
}
