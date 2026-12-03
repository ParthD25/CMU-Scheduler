// Pure helpers for the Files archive (no Firebase). Safe for node:test (load it after ./ts-resolve.mjs).
import { DATA_MODE_FILE_PREFIX, dataModeOf, type DataMode } from "./types";

export const ALL_PROGRAMS = "All programs";
export const SHARED_INPUTS = "Shared inputs";
export const DELETED_TERMS = "Deleted-terms";
export const FILE_MAX_MB = 3;
export const ARCHIVE_MAX_BYTES = FILE_MAX_MB * 1024 * 1024;
export const ARCHIVE_ACCEPT = [".xlsx", ".xlsm", ".csv", ".pdf"] as const;

const SCHOOL_KEYS = new Set(["conflict_sheets", "curriculum_map", "room_capacity", "master_sheet"]);
const ALL_PROGRAM_FILES = new Set([
  "s3_rosters.xlsx",
  "schedule.xlsx",
  "assignments.xlsx",
  "conflict_sheets.xlsx",
  "section_capacity.xlsx",
  "school_master.xlsx",
  "audit.xlsx",
  "rejected.xlsx",
  "diff.xlsx",
  "advisors.zip",
  // round 9: a professor's roster is for one section, not one program; the zip of them all is not filed
  "section_roster.xlsx",
  "section_rosters.zip",
]);

export type ArchiveSource = "run" | "export" | "upload" | "manual";

/** The school-wide exports every build files under All programs (the browser produces them with the engine). */
export const RUN_EXPORTS = ["s3_rosters.xlsx", "schedule.xlsx", "assignments.xlsx", "conflict_sheets.xlsx", "section_capacity.xlsx"] as const;

/** One output a run's filing is expected to put under Files: `kind` is the file as POST /api/files stores it
 *  ("schedule.xlsx", "advisor_BIDA.xlsx", "cheat_sheet.xlsx"), `program` the folder it goes in. */
export interface RunOutput {
  kind: string;
  program: string;
}

/**
 * Every output a run's filing is expected to produce (2026-11-05, Set B QA: the server records each as "filing
 * pending" when the run is created or marked final, and the browser files them in this order): an advisor workbook per
 * program the run covers, the school-wide exports under All programs, then a cheat sheet per program. `runPrograms`
 * empty means every program of the dataset, as the engine and fileAdvisorWorkbooks read it. One pure rule shared by the
 * browser (auto-archive.ts) and the server (archive.ts expectRunFilings), so what is expected is what is filed.
 */
export function expectedRunOutputs(runPrograms: readonly string[], datasetPrograms: readonly string[]): RunOutput[] {
  const programs = [...new Set(runPrograms.length ? runPrograms : datasetPrograms)];
  return [
    ...programs.map((program) => ({ kind: `advisor_${program}.xlsx`, program })),
    ...RUN_EXPORTS.map((kind) => ({ kind, program: ALL_PROGRAMS })),
    ...programs.map((program) => ({ kind: "cheat_sheet.xlsx", program })),
  ];
}

export function isAllowedArchiveName(name: string): boolean {
  const n = name.toLowerCase();
  return ARCHIVE_ACCEPT.some((ext) => n.endsWith(ext));
}

/** 2026-11-02 (SEC-001): a name part with a path separator or a control character, never filed: the zip's entry is
 *  `year/program/filename`, so "../x.xlsx" could land outside the folder a colleague extracts into. */
export const UNSAFE_NAME_RE = /[\\/\u0000-\u001f\u007f]/;

/** A filed program or file name as a zip entry part: separators and control characters become "-", leading dots go
 *  (files filed before SEC-001 too). Spaces and case stay, so the names people see don't change. */
export function zipPart(raw: string, fallback = "file"): string {
  const t = String(raw ?? "").replace(/[\\/\u0000-\u001f\u007f]+/g, "-").replace(/^[.\s]+/, "").trim();
  return t || fallback;
}

/** 2026-11-02 (SEC-002): the content type a download is served with, from the allowed extension, never the type the
 *  uploader sent. */
export function contentTypeFor(filename: string): string {
  const n = filename.toLowerCase();
  if (n.endsWith(".xlsx")) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (n.endsWith(".xlsm")) return "application/vnd.ms-excel.sheet.macroEnabled.12";
  if (n.endsWith(".csv")) return "text/csv; charset=utf-8";
  if (n.endsWith(".pdf")) return "application/pdf";
  if (n.endsWith(".zip")) return "application/zip";
  return "application/octet-stream";
}

/** An attachment header any file name fits: an ASCII fallback (quotes, backslashes and non-ASCII replaced) and the
 *  exact name as RFC 5987 filename* (2026-11-02, SEC-002: a name above U+00FF made the Headers constructor throw). */
export function attachmentHeader(filename: string): string {
  const name = zipPart(filename);
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

export function archiveSizeError(bytes: number, name = "This file"): string | null {
  if (bytes <= 0) return "This file is empty.";
  if (bytes > ARCHIVE_MAX_BYTES) {
    return `${name} is larger than ${FILE_MAX_MB} MB.`;
  }
  return null;
}

const ARCHIVE_TZ = "America/New_York";

/** Local Heinz timestamp (America/New_York), not UTC. */
export function stamp(now: Date = new Date(), timeZone = ARCHIVE_TZ): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  const hour = parts.hour === "24" ? "00" : parts.hour;
  return `${parts.year}${parts.month}${parts.day}-${hour}${parts.minute}${parts.second}`;
}

export function safePart(raw: string, fallback = "file"): string {
  const t = raw
    .replace(/[^\w.\-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return t || fallback;
}

/** The data-mode prefix (`DEMO_` / `TEST_`; none for real data) in front of a file name, once: a name that already
 *  starts with it (the engine names its own files this way too) is left alone. */
export function withDataModePrefix(name: string, dataMode: DataMode | undefined): string {
  const prefix = DATA_MODE_FILE_PREFIX[dataModeOf(dataMode)]; // round 9 (QA D4): an unknown mode gets no prefix
  return !prefix || name.startsWith(prefix) ? name : `${prefix}${name}`;
}

/** The longest filed name: createArchiveFile and recordArchiveFailure keep this many characters, so archiveFilename
 *  never makes a longer one (round 10, F5). */
export const ARCHIVE_NAME_MAX = 180;

/** `-r3v5`: the run and version a filed copy was made from (round 10, F5), the same "Run #3 v5" its stamp reads; empty
 *  unless both are whole numbers from 1 (an upload or a person's own file has no run). */
export function runVersionTag(runNumber?: number | null, versionNumber?: number | null): string {
  const whole = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1;
  return whole(runNumber) && whole(versionNumber) ? `-r${runNumber}v${versionNumber}` : "";
}

/** `{DEMO_|TEST_}[FINAL-]{term}-{program}-{kind}[-r{n}v{m}]-{timestamp}.ext` so runs never overwrite each other, a
 *  filed copy from a term that is not the real class says so in its name, and a run's output names the run and version
 *  it was made from (round 10, F5). At most ARCHIVE_NAME_MAX characters: a long term, program or kind is shortened
 *  (the longest first), never the run and version, the timestamp or the extension. */
export function archiveFilename(opts: {
  termName: string;
  program: string;
  kind: string;
  originalName?: string;
  at?: Date;
  /** Files of a run that was marked final start with FINAL-. */
  final?: boolean;
  /** The term's data mode: test and demo terms prefix the name (TEST_ / DEMO_). */
  dataMode?: DataMode;
  /** Round 10 (F5): the run and version of a run's output (`-r3v5`); both or neither. */
  runNumber?: number | null;
  versionNumber?: number | null;
}): string {
  const ext = (opts.originalName?.match(/(\.[a-z0-9]+)$/i)?.[1] ?? ".xlsx").toLowerCase();
  const parts = [safePart(opts.termName, "term"), safePart(opts.program, "program"), safePart(opts.kind, "file")];
  const tail = `${runVersionTag(opts.runNumber, opts.versionNumber)}-${stamp(opts.at)}${ext}`;
  const named = () => withDataModePrefix(`${opts.final ? "FINAL-" : ""}${parts.join("-")}${tail}`, opts.dataMode);
  let name = named();
  while (name.length > ARCHIVE_NAME_MAX) {
    const i = parts.reduce((longest, p, j) => (p.length > parts[longest].length ? j : longest), 0);
    if (parts[i].length <= 1) break; // only an absurd extension is left; createArchiveFile refuses that name anyway
    parts[i] = parts[i].slice(0, -1).replace(/[-.]+$/, "") || parts[i].slice(0, 1);
    name = named();
  }
  return name;
}

/** The version a filed copy names (round 10, F5), as POST /api/files stores it: kept only with a run, an id of letters
 *  and digits and a whole number from 1, both or neither; anything else is dropped and the file is still filed. */
export function fileVersion(body: { runId?: unknown; versionId?: unknown; versionNumber?: unknown }): {
  versionId: string | null;
  versionNumber: number | null;
} {
  const id = typeof body.versionId === "string" && /^[A-Za-z0-9]{1,64}$/.test(body.versionId) ? body.versionId : null;
  const n = body.versionNumber;
  const number = typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 1_000_000 ? n : null;
  return body.runId && id && number ? { versionId: id, versionNumber: number } : { versionId: null, versionNumber: null };
}

/** The one name for the zip of program files, from the Export page and the email panel alike:
 *  `{DEMO_|TEST_}program_files_{FINAL|DRAFT}_run{n}.zip`. */
export function programFilesZipName(term: { dataMode: DataMode }, final: boolean, runNumber: number): string {
  return withDataModePrefix(`program_files_${final ? "FINAL" : "DRAFT"}_run${runNumber}.zip`, term.dataMode);
}

/** The filed copy's kind for an export (round 9): a section's roster names its section ("section_roster-95-703-A"),
 *  so the rosters of two sections are told apart in Files; every other file is its own name without .xlsx. */
export function exportArchiveKind(file: string, section?: string): string {
  const kind = file.replace(/\.xlsx$/i, "");
  return file === "section_roster.xlsx" && section ? `${kind}-${safePart(section)}` : kind;
}

export function folderForExport(file: string, program?: string): string {
  if (program && program !== ALL_PROGRAMS) return program;
  const advisor = /^advisor_(.+)\.xlsx$/i.exec(file);
  if (advisor) return advisor[1];
  if (file === "cheat_sheet.xlsx") return program || ALL_PROGRAMS;
  if (ALL_PROGRAM_FILES.has(file) || SCHOOL_KEYS.has(file)) return ALL_PROGRAMS;
  return program || ALL_PROGRAMS;
}

/**
 * The `program` field of an engine `export` request. The engine accepts it only on cheat_sheet.xlsx; an
 * advisor_{PROGRAM}.xlsx already names its program, and sending `program` with it (or with any school-wide file) is
 * a 400. Auto-filing used to send it with every advisor workbook: one rejected call per program after each build.
 */
export function exportProgramArg(file: string, program?: string): string | undefined {
  return file === "cheat_sheet.xlsx" && program && program !== ALL_PROGRAMS ? program : undefined;
}

/**
 * What an auto-filed run output depends on. Hashed by the browser (sha256) and stored on the filed document so the
 * same inputs (dataset, assignments, unplaced, settings, programs, file, program, run status, version) are filed
 * once: a page reload that re-files the same version costs one read instead of a chunked write. The version is in it
 * (round 10 review): the file is stamped and named for its run and version (-r3v5) and carries its versionId, so
 * another run or version with the same content (a new draft from FINAL marked final, a change undone) is filed anew,
 * never answered with a copy made for another.
 */
export function archiveInputKey(opts: {
  datasetId?: string | null;
  dataset: unknown;
  assignments: unknown;
  unplaced: unknown;
  settings: unknown;
  programs: readonly string[];
  file: string;
  program: string;
  runStatus: string;
  practice: boolean;
  termName: string;
  /** The version the file is made from (archiveRunOutputs' versionId); required, so every caller passes it. */
  versionId: string | null;
  /** PR 4a.1: the Rooms page's seats the file was made with (rooms.ts runSeats' key; "" for the run's own), so a room
   *  lowered since files a new copy instead of answering "unchanged" with one that shows the room as fine */
  seatsKey?: string;
}): string {
  const data = opts.datasetId ? `id:${opts.datasetId}` : JSON.stringify(opts.dataset);
  return [
    data,
    JSON.stringify(opts.assignments),
    JSON.stringify(opts.unplaced),
    JSON.stringify(opts.settings),
    [...opts.programs].sort().join(","),
    opts.file,
    opts.program,
    opts.runStatus,
    opts.practice ? "practice" : "",
    opts.termName,
    opts.versionId ?? "",
    // only when some room is lowered, so every key from before (and with no saved seat lower) stays as it was
    ...(opts.seatsKey ? [`seats:${opts.seatsKey}`] : []),
  ].join("\n");
}

export function folderForSchoolInput(key: string, programsInFile: string[]): string {
  if (key === "master_sheet" && programsInFile.length === 1) return programsInFile[0];
  if (key === "conflict_sheets" && programsInFile.length === 1) return programsInFile[0];
  return SHARED_INPUTS;
}

/** The folder of a direct five-table upload (students, sections, programs, program_settings, exemptions): the one
 *  program the file covers when there is exactly one, else Shared inputs. */
export function folderForTableInput(kind: string, programsInFile: readonly string[]): string {
  void kind;
  const programs = programsInFile.filter(Boolean);
  return programs.length === 1 ? programs[0] : SHARED_INPUTS;
}

/** Year + program from a filename or term name. Empty strings mean "ask". */
export function suggestArchiveFolder(opts: {
  filename?: string;
  termYear?: number;
  termName?: string;
  programs?: string[];
  contentsHint?: string;
}): { year: number | null; program: string | null } {
  const text = `${opts.filename ?? ""} ${opts.termName ?? ""} ${opts.contentsHint ?? ""}`;
  const yearMatch = text.match(/\b(20\d{2})\b/);
  const year = opts.termYear ?? (yearMatch ? Number(yearMatch[1]) : null);
  const programs = opts.programs ?? [];
  if (programs.length === 1) return { year, program: programs[0] };
  const lower = text.toLowerCase();
  const hit = programs.find((p) => p && lower.includes(p.toLowerCase()));
  if (hit) return { year, program: hit };
  if (/conflict|curriculum|room|master/.test(lower)) return { year, program: SHARED_INPUTS };
  if (/all programs|roster|schedule|assignment/.test(lower)) return { year, program: ALL_PROGRAMS };
  return { year, program: programs.length ? ALL_PROGRAMS : null };
}

function fileKindOf(f: { kind?: string; filename?: string; id: string }): string {
  if (f.kind) return f.kind;
  const name = f.filename ?? "";
  const m = name.match(/-([A-Za-z0-9_]+)(?:-r\d+v\d+)?-\d{8}-\d{6}\.[a-z0-9]+$/i); // round 10 (F5): past -r{n}v{m}
  return m?.[1] ?? (name || f.id);
}

/** Newest file of each kind in a year/program folder. Older copies are not Latest. */
export function markLatest<
  T extends { program: string; year: number; createdAt: string; id: string; runId?: string; kind?: string; filename?: string },
>(files: T[]): Set<string> {
  const groups = new Map<string, T[]>();
  for (const f of files) {
    const key = `${f.year}/${f.program}`;
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  const latest = new Set<string>();
  for (const group of groups.values()) {
    const byKind = new Map<string, T>();
    for (const f of group) {
      const kind = fileKindOf(f);
      const prev = byKind.get(kind);
      if (!prev || f.createdAt > prev.createdAt) byKind.set(kind, f);
    }
    for (const f of byKind.values()) latest.add(f.id);
  }
  return latest;
}

export function archivedFolderName(status: "archived" | "deleted", termName: string): string {
  if (status === "deleted") return DELETED_TERMS;
  return `Archived · ${termName}`.slice(0, 40);
}

export function isDeletedTermsFolder(program: string, termStatus?: string): boolean {
  return termStatus === "deleted" || program === DELETED_TERMS || program.startsWith("Deleted ·");
}

/** How a filed document came to be under Files, as one plain word next to its name: the school workbook as uploaded
 *  ("original"), a Build's output ("built"), an Export someone downloaded ("download"), a person's own Add a file
 *  ("added"). */
export function fileSourceLabel(source: ArchiveSource | string): string {
  switch (source) {
    case "upload":
      return "original";
    case "run":
      return "built";
    case "export":
      return "download";
    case "manual":
      return "added";
    default:
      return "filed";
  }
}

/** The Files page's Term filter value for rows with no term. A hyphen is never a term id (ids are letters and digits
 *  only), so it cannot collide with one; "" means every term. */
export const NO_TERM_FILTER = "-";

/** Whether a filed document passes the Term filter: "" keeps every row, NO_TERM_FILTER the rows filed with no term,
 *  any other value the rows of that one term. */
export function matchesTermFilter(file: { termId?: string | null }, filter: string): boolean {
  if (!filter) return true;
  if (filter === NO_TERM_FILTER) return !file.termId;
  return file.termId === filter;
}

/** The run whose files carry the FINAL label: the term's stored finalRunId, else its head run when that run is final
 *  (older terms were marked final before finalRunId existed). Null when the term has no final run. */
export function finalRunIdOf(term: {
  finalRunId?: string | null;
  headRun?: { id: string; status: string } | null;
}): string | null {
  if (typeof term.finalRunId === "string" && term.finalRunId) return term.finalRunId;
  const head = term.headRun;
  return head && head.status === "final" ? head.id : null;
}
