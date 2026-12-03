// Pure helpers for the Upload page's file state (round 8, QA U13-U20): when a staged school workbook counts as the
// same file, what a changed file makes stale, when Build may run, and the caps on long lists in messages. No React
// and no browser APIs, so upload-state.test.mjs loads this file directly.
import { cutWhole } from "@/lib/choices";
import { isErrorGroup, type ConvertWarningGroup } from "@/lib/convert-snapshot";
import { dataModeOf, type DatasetMeta, type FileKind, type Issue, type IssueAbout, type SchoolBundleResult, type SchoolWorkbookKey } from "@/lib/types";
import { foldNotes, parseAbout } from "@/lib/warning-fold";

/** Whether Upload offers "Load fake demo workbooks" (round 9, QA D8): only on a Test term or a term of demo data made
 *  by the app, so fake students can never be loaded into a real term by mistake. A missing or unknown data mode reads
 *  as real (dataModeOf), so the button stays hidden there too. */
export const offersDemoWorkbooks = (dataMode: unknown): boolean => {
  const mode = dataModeOf(dataMode);
  return mode === "test" || mode === "synthetic";
};

export const SCHOOL_KEY_ORDER: SchoolWorkbookKey[] = ["conflict_sheets", "curriculum_map", "room_capacity", "master_sheet"];

export interface FileLike {
  name: string;
  size: number;
  lastModified: number;
}

/** "name|size|lastModified": the same file chosen again gives the same signature; a re-saved file does not. */
export const fileSignature = (f: FileLike): string => `${f.name}|${f.size}|${f.lastModified}`;

/** The staged set as one string (slot=signature in slot order). Build converts when it differs from the signature
 *  of the last successful convert (memory.convertedFrom). */
export function convertSignature(files: Partial<Record<SchoolWorkbookKey, FileLike>>): string {
  return SCHOOL_KEY_ORDER.filter((k) => files[k])
    .map((k) => `${k}=${fileSignature(files[k] as FileLike)}`)
    .join(";");
}

/** True while the workbooks in the slots are still the ones a convert started from. A convert whose workbooks were
 *  replaced or removed while it ran is dropped: nothing of it fills the slots or is built from. */
export const convertStillCurrent = (
  started: Partial<Record<SchoolWorkbookKey, FileLike>>,
  now: Partial<Record<SchoolWorkbookKey, FileLike>>,
): boolean => convertSignature(started) === convertSignature(now);

export const CONVERT_STALE_MESSAGE =
  "A school workbook changed during the convert, so its result was not used. Press Build schedule or Convert only again.";

/** The file pickers, Remove buttons and drop targets wait while a convert, a build or a save is running, so the files
 *  on screen are always the ones being used. A check alone does not lock them (a newer check replaces it). */
export const filesLocked = (busy: string | null): boolean => busy !== null && busy !== "validate";

/** True when the file in a slot changed: a different signature, a file where there was none, or none where there was. */
export function schoolFileChanged(previous: FileLike | undefined, next: FileLike | null): boolean {
  if (!previous && !next) return false;
  if (!previous || !next) return true;
  return fileSignature(previous) !== fileSignature(next);
}

/** The slice of session memory a convert fills and a changed workbook makes stale. */
export interface ConvertMemory {
  validate: unknown;
  bundleExtras: unknown;
  convertSnapshot: unknown;
  convertRawStudents: string | null;
  /** convertSignature() of the files the slot CSVs were converted from; null = nothing converted (or stale). */
  convertedFrom: string | null;
  /** The table slots the last convert filled (deleted when a workbook changes; a pasted exemptions list is not). */
  convertedKinds: FileKind[];
  /** The last convert failed: Build stays off until a file changes. */
  convertFailed: boolean;
  /** The students the last convert stopped at ("Fix the Master sheet first"), kept so Build can still say how many
   *  after a page change (the declined convert saves no snapshot, so its groups are gone); 0 otherwise. */
  leftOutStop: number;
  /** convertSignature() of the workbooks whose rows without a program the person agreed to leave out ("Build
   *  without them"); null = not asked yet, or a workbook changed since. */
  leftOutAckFor: string | null;
  /** convertSignature() of the workbooks whose file names name another term and the person said "Build anyway". */
  termHintAckFor: string | null;
}

/** What the page clears alongside (React state): the convert banner, warning lines and groups, detected programs,
 *  the engine's program map and raw students CSV, the check result, the card errors and the red error group. The
 *  confirmed program-code picks are kept (they belong to the term, not the file). */
export const CONVERT_STATE_CLEARED = [
  "bundleNote",
  "bundleLines",
  "bundleGroups",
  "detectedPrograms",
  "programMap",
  "unknownTracks",
  "rawStudentsCsv",
  "programOptions",
  "result",
  "error",
  "schoolCardError",
] as const;

/** A school workbook changed: forget the converted slots and everything derived from them. Returns the slots emptied
 *  (the page calls forgetKind for each). The schedule rows hang off `bundleExtras` (prepare.ts), so they go with it. */
export function invalidateConvert(mem: ConvertMemory, uploaded: Map<FileKind, unknown>): FileKind[] {
  const removed: FileKind[] = [];
  for (const kind of mem.convertedKinds) if (uploaded.delete(kind)) removed.push(kind);
  mem.convertedKinds = [];
  mem.convertedFrom = null;
  mem.convertFailed = false;
  mem.leftOutStop = 0;
  mem.validate = null;
  mem.bundleExtras = null;
  mem.convertSnapshot = null;
  mem.convertRawStudents = null;
  mem.leftOutAckFor = null;
  mem.termHintAckFor = null;
  return removed;
}

/** The converter's group for Master rows left out because they have no program / track. */
export const MISSING_PROGRAM = "missing_program";
/** How many left-out rows the question lists by row and ID (the converter sends at most five as examples). */
export const LEFT_OUT_SHOWN = 5;

/** What a finished convert lets through (round 8.1, B1). Engine errors, or any error-level group other than the rows
 *  left out for having no program, block as before (`block`: the sentences to show). Rows without a program are asked
 *  about once per set of workbooks (`ask`: the group), unless the person already agreed for this `signature`. */
export function convertGate(
  res: { errors: readonly string[]; warningGroups?: readonly ConvertWarningGroup[] | null },
  ackedSignature: string | null,
  signature: string,
): { block: string[] | null; ask: ConvertWarningGroup | null } {
  const groups = res.warningGroups ?? [];
  const others = groups.filter((g) => isErrorGroup(g) && g.type !== MISSING_PROGRAM);
  if (res.errors.length || others.length) {
    return { block: res.errors.length ? [...res.errors] : others.map((g) => g.message || g.label), ask: null };
  }
  const leftOut = groups.find((g) => g.type === MISSING_PROGRAM) ?? null;
  return { block: null, ask: leftOut && ackedSignature !== signature ? leftOut : null };
}

/** "Row 7: test0004" from the converter's line "master sheet row 7: test0004 has no program / track; row left out"
 *  ("Row 7" when the line names no ID); the line as it is when it is not one of those. */
export function leftOutRow(line: string): string {
  const m = /\brow (\d+): (?:(\S+) has )?no program/i.exec(line);
  if (!m) return line;
  return m[2] ? `Row ${m[1]}: ${m[2]}` : `Row ${m[1]}`;
}

/** The question asked before a convert leaves rows out (round 8.1, B1): the people, by row and ID, capped. */
export function leftOutQuestion(group: Pick<ConvertWarningGroup, "count" | "examples" | "message">): {
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel: string;
} {
  const n = Math.max(group.count, group.examples.length);
  const shown = group.examples.slice(0, LEFT_OUT_SHOWN).map(leftOutRow);
  const more = n - shown.length;
  return {
    title: `${n} student${n === 1 ? " has" : "s have"} no program`,
    body: ["They will be left out of this schedule.", ...shown, ...(more > 0 ? [`and ${more} more`] : [])].join("\n"),
    confirmLabel: "Build without them",
    cancelLabel: "Fix the Master sheet first",
  };
}

/** The students a "Fix the Master sheet first" stopped at, when nothing else in the failed convert was wrong: the
 *  count on the convert's groups on screen, else the one kept in session memory (after a page change the groups are
 *  gone); 0 when the convert did not fail or failed for another reason. */
export function leftOutStopCount(
  convertFailed: boolean,
  groups: readonly ConvertWarningGroup[],
  remembered: number,
): number {
  if (!convertFailed || groups.some((g) => isErrorGroup(g) && g.type !== MISSING_PROGRAM)) return 0;
  return groups.find((g) => g.type === MISSING_PROGRAM)?.count ?? remembered;
}

/** Convert warning lines worth keeping in the dataset's import report (QA W09), so Results can show them later: rows
 *  that got placeholder IDs, placements naming a section not on the courses tab or TBA, and Master rows left out for
 *  having no program (round 8.1, B1). */
export const REPORT_WORTHY = /placeholder|not on the courses tab|unknown section|\bTBA\b|row left out/i;

// ---------- 2026-11-20 (the owner: Erin does not need notes about classes no program uses) ----------
/** What each convert line is about (null: an unmarked line), from the engine's `inventory` marks, matched on the line
 *  as the engine wrote it or as capListsInText shows it. Every mark is read by parseAbout. */
export function convertLineAbouts(
  res: Pick<SchoolBundleResult, "inventory">,
  lines: readonly string[],
): (IssueAbout | null)[] {
  const byText = new Map<string, IssueAbout>();
  for (const m of res.inventory ?? []) {
    const about = parseAbout(m);
    if (!about || typeof m.message !== "string") continue;
    byText.set(m.message, about);
    byText.set(capListsInText(m.message), about);
  }
  return lines.map((l) => byText.get(l) ?? null);
}

/** The convert's groups with `marks`: what each member line is about, in order (warning-fold.ts foldGroup). A group
 *  with no `members` (the Errors group, an older engine) or members that do not match its count gets none. */
export function groupsWithMarks(
  res: Pick<SchoolBundleResult, "inventory" | "warnings" | "warningGroups">,
): ConvertWarningGroup[] {
  const byText = new Map<string, IssueAbout>();
  for (const m of res.inventory ?? []) {
    const about = parseAbout(m);
    if (about && typeof m.message === "string") byText.set(m.message, about);
  }
  return (res.warningGroups ?? []).map(({ members, ...g }) => {
    if (!Array.isArray(members) || members.length !== g.count || !byText.size) return g;
    return { ...g, marks: members.map((i) => byText.get(res.warnings[i] ?? "") ?? null) };
  });
}

/** The convert lines kept in the dataset's import report (REPORT_WORTHY), each with what it is about. */
export function convertReportIssues(lines: readonly string[], abouts: readonly (IssueAbout | null)[] | undefined): Issue[] {
  const out: Issue[] = [];
  lines.forEach((l, i) => {
    if (!REPORT_WORTHY.test(l)) return;
    const about = abouts?.[i];
    // round 8: cut before a character, never inside an emoji (store.ts createDataset keeps an older tab's cut)
    out.push({ file: null, row: null, message: cutWhole(l, 400), ...(about ? { about } : {}) });
  });
  return out;
}

/** Every warning line of a build, the ones shown first and the folded ones after: Build acknowledges all of them and
 *  the import report keeps all of them (nothing is dropped, only the order changes). */
export function shownFirst<T extends { about?: IssueAbout | null }>(lines: readonly T[], use: ReadonlySet<string> | null): T[] {
  const { shown, folded } = foldNotes(lines, use);
  return [...shown, ...folded];
}

// ---------- 2026-11-05: the owner's upload lifecycle rule (first setup vs later terms) ----------
/** What the workspace and the term already hold, as the school-workbook gate reads it. */
export interface DocsOnFile {
  /** Rooms the next convert can use without a Room capacity workbook: the workspace's rooms on file (the workbook as
   *  last uploaded in any term) plus capacities saved on the Rooms page (rooms.ts roomsOnFileCount). */
  rooms: number;
  /** Programs with a core list on file for this term (term.programs: the last upload's, or the ones copied from the
   *  term it was started from). */
  programs: number;
}
export interface RequiredSlot {
  key: SchoolWorkbookKey;
  label: string;
  /** Why it is needed now, one short clause. */
  why: string;
}
const SLOT_LABEL: Record<SchoolWorkbookKey, string> = {
  conflict_sheets: "Conflict Sheets",
  curriculum_map: "Curriculum map",
  room_capacity: "Room capacity",
  master_sheet: "Master sheet",
};
/** The school workbooks a Build needs and does not have yet. The Master sheet (students, the courses tab) and the
 *  Conflict Sheets (this term's offerings and review meetings) are term-specific and always needed. The Curriculum
 *  map is needed until the term has core lists on file (its first upload, or the programs copied from the term it was
 *  started from); after a convert, programsWithoutCores says whether those cover this Master. The Room capacity
 *  workbook is needed only while the workspace has no rooms on file: the first upload fills the rooms on file and
 *  every later term reuses them (the Rooms page edits them without a file). The first setup of a workspace therefore
 *  asks for all four once; a returning term drops the Master and the Conflict Sheets and builds. */
export function requiredSchoolSlots(staged: Partial<Record<SchoolWorkbookKey, unknown>>, onFile: DocsOnFile): RequiredSlot[] {
  const out: RequiredSlot[] = [];
  const need = (key: SchoolWorkbookKey, why: string) => {
    if (!staged[key]) out.push({ key, label: SLOT_LABEL[key], why });
  };
  need("master_sheet", "the students and the courses tab for this term");
  need("conflict_sheets", "this term's offerings and review meetings");
  if (onFile.programs === 0) need("curriculum_map", "no core lists on file for this term yet");
  if (onFile.rooms === 0) need("room_capacity", "no rooms on file for this workspace yet (the first upload keeps them)");
  return out;
}

/** True while the workspace has none of the slow-changing documents on file: the first setup, when Upload shows the
 *  completeness check and asks for all four workbooks. */
export const isFirstSetup = (onFile: DocsOnFile): boolean => onFile.rooms === 0 && onFile.programs === 0;

/** The programs whose students are in the checked dataset but that have no core list in it (none at all, or an
 *  empty one): the Build would place nothing for them, so it waits for the Curriculum map (the owner's rule: never
 *  build without a core list). `scope` = term.programsInScope; [] means every program counts. Sorted, each once. */
export function programsWithoutCores(
  ds: { students: readonly { program: string }[]; programs: readonly { name: string; coreCourses: readonly string[] }[] },
  scope: readonly string[] = [],
): string[] {
  const cores = new Map(ds.programs.map((p) => [p.name.trim().toUpperCase(), p.coreCourses.length]));
  const inScope = new Set(scope.map((p) => p.trim().toUpperCase()));
  const out = new Set<string>();
  for (const s of ds.students) {
    const name = (s.program ?? "").trim().toUpperCase();
    if (!name || (inScope.size && !inScope.has(name))) continue;
    if (!cores.get(name)) out.add(s.program.trim());
  }
  return [...out].sort((a, b) => a.localeCompare(b));
}

/** The Room capacity card's line under an empty slot: what the next convert uses instead, or that it is needed. */
export function roomSlotNote(
  sheet: { rooms: readonly unknown[]; termName?: string; uploadedAt?: string; filename?: string } | null | undefined,
  savedCaps: number,
): { text: string; required: boolean } {
  const n = sheet?.rooms.length ?? 0;
  if (n) {
    const when = sheet?.uploadedAt ? new Date(sheet.uploadedAt) : null;
    const date = when && !Number.isNaN(when.getTime()) ? when.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }) : "";
    const from = [sheet?.filename ? `${sheet.filename}` : "", sheet?.termName ? `uploaded with ${sheet.termName}` : "", date].filter(Boolean).join(", ");
    return {
      text: `Optional: ${n} room${n === 1 ? "" : "s"} on file for this workspace${from ? ` (${from})` : ""}. Build reuses them; choose a file only when rooms changed. Edit a room on the Rooms page.`,
      required: false,
    };
  }
  if (savedCaps) {
    return {
      text: `Optional: ${savedCaps} room${savedCaps === 1 ? "" : "s"} saved on the Rooms page; no room sheet on file yet. Drop the Room capacity workbook once to keep every room's seats on file.`,
      required: false,
    };
  }
  return { text: "Needed for the first setup: no rooms on file for this workspace yet. Later terms reuse them.", required: true };
}

export interface BuildGate {
  termOpen: boolean;
  /** 2026-11-20: questions about the exemptions sheet still waiting for an answer (sheet-questions.ts). Missing on a
   *  caller from before the questions: no block. 2026-11-20 (the owner): an either-or cell with no office pick is NOT a
   *  block: it takes the first course by default (no "which default" question; the panel's picks are optional). */
  sheetBlock?: boolean;
  /** Sections + students (+ programs or the term's) are in the table slots. */
  canValidate: boolean;
  hasSchoolStaged: boolean;
  hasSavedDataset: boolean;
  /** Any table slot holds a file. */
  slotsFilled: boolean;
  convertFailed: boolean;
  /** Guessed or unknown program codes without a pick. */
  programCodesPending: number;
  /** The last check found errors and no reconvert is pending: Build would fail the same way. */
  resultFailed: boolean;
  modeBlock: boolean;
  /** An optional course-choice override pick is still saving: the build waits for it so the pick reaches this build. */
  choicesSaving: boolean;
  /** 2026-11-05: the school workbooks still needed (requiredSchoolSlots) when Build would convert school workbooks:
   *  staged ones, or none staged and nothing else to build from. Empty on the table-slot path and a saved dataset. */
  missingDocs?: readonly RequiredSlot[];
  /** 2026-11-05: programs in the checked files with no core list (programsWithoutCores): Build waits for the
   *  Curriculum map. Empty until a check has run. */
  coresMissing?: readonly string[];
  /** 2026-11-05 (PR #131 review): on the school-workbook path, what is on file is not known yet ("loading": GET
   *  rooms has not answered) or could not be read ("failed"). The gate fails closed: nothing can be called optional
   *  until the rooms on file are known, or a first setup could build without its workbooks. */
  docsUnknown?: "loading" | "failed";
}

/** One rule for the Build button. */
export function canBuildFrom(g: BuildGate): boolean {
  if (!g.termOpen || g.sheetBlock || g.convertFailed || g.modeBlock || g.resultFailed || g.choicesSaving) return false;
  if (g.programCodesPending > 0) return false;
  if (g.missingDocs?.length || g.coresMissing?.length || g.docsUnknown) return false;
  return g.canValidate || g.hasSchoolStaged || (g.hasSavedDataset && !g.slotsFilled);
}

const students = (n: number) => `${n} student${n === 1 ? "" : "s"}`;

/** Why the Build button is off, in one sentence for its title and the line next to it (round 8.1, B1); null when
 *  Build can run. `leftOut` = the students the last convert stopped at ("Fix the Master sheet first"), 0 otherwise.
 *  `problemsShown` = the convert's error or a red group is on the page; only then does the sentence point at a list
 *  (after a page change or Dismiss nothing is listed, and Convert only shows the problems again). */
export function buildBlockedReason(g: BuildGate & { leftOut?: number; problemsShown?: boolean }): string | null {
  if (canBuildFrom(g)) return null;
  if (!g.termOpen) return "This term is closed. Start a new term from History to build a schedule.";
  if (g.choicesSaving) return "Saving your picks…";
  if (g.convertFailed) {
    if (g.leftOut) {
      return `${students(g.leftOut)} ${g.leftOut === 1 ? "has" : "have"} no program on the Master sheet. Fill it in, save the file and choose it again.`;
    }
    return g.problemsShown
      ? "The last convert found problems (listed above). Fix the file, then choose it again."
      : "The last convert of these files found problems. Press Convert only to see them again, or choose a fixed file.";
  }
  if (g.programCodesPending > 0) {
    return `${g.programCodesPending} program code${g.programCodesPending === 1 ? " needs" : "s need"} your pick under What the files say.`;
  }
  if (g.docsUnknown === "loading") return "Checking what is on file for this workspace…";
  if (g.docsUnknown === "failed") return "Couldn't read the rooms on file for this workspace. Reload the page, then try again.";
  if (g.missingDocs?.length) {
    const labels = g.missingDocs.map((d) => d.label);
    return `Still needed: ${labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`} (see the checklist above).`;
  }
  if (g.coresMissing?.length) {
    return `${g.coresMissing.length === 1 ? "A program has" : `${g.coresMissing.length} programs have`} no core list on file (${capList(g.coresMissing, 6)}). Drop the Curriculum map, then Build schedule.`;
  }
  if (g.sheetBlock) return SHEET_BLOCK_REASON;
  if (g.modeBlock) return "Fix the data-mode mismatch before building.";
  if (g.resultFailed) return "Fix errors before building.";
  return "Add files above, then Build schedule.";
}

export const SHEET_BLOCK_REASON = "Answer the questions about the exemptions sheet in the panel above.";
/** Build's stop after the save when a question about the exemptions sheet still waits (the check may have found one). */
export const SHEET_STEP_NOTE = "Answer the questions about the exemptions sheet in the panel above, then press Build schedule again.";

export interface RunSettingsGate {
  /** The last check passed and gave a dataset. */
  resultOk: boolean;
  modeBlock: boolean;
  /** An optional course-choice override pick is still saving. */
  choicesSaving: boolean;
  /** 2026-11-20: questions about the exemptions sheet still waiting for an answer. */
  sheetPending?: boolean;
  /** Guessed or unknown program codes without a pick (when the code gate applies). */
  programCodesPending: number;
  convertFailed: boolean;
  /** The workbooks on screen are not the ones the table slots came from. */
  needsConvert: boolean;
}

/** "Open run settings" saves the checked dataset just as Build does, so it waits for the same things: the program
 *  codes, a convert that failed or is out of date, the course choices and a pick still saving. */
export function canOpenRunSettings(g: RunSettingsGate): boolean {
  if (!g.resultOk || g.modeBlock || g.sheetPending || g.choicesSaving || g.convertFailed || g.needsConvert) return false;
  return g.programCodesPending === 0;
}

export const PICK_SAVING_NOTE = "A course choice is still saving. Press Build schedule again once it is saved.";

/** 2026-11-20 (the owner): an either-or cell with no office pick takes the first course by default, so an undecided
 *  choice no longer stops Build (no "which default" question). The build still waits for an optional override pick
 *  that is still saving, so it reaches this build. Null to go on. */
export function choicesStepStop(saving: boolean): { note: string; replacePanel: boolean } | null {
  if (saving) return { note: PICK_SAVING_NOTE, replacePanel: false };
  return null;
}

export const LIST_CAP = 10;

/** "a, b, c and 7 more": at most `cap` items spelled out. */
export function capList(items: readonly string[], cap = LIST_CAP): string {
  if (items.length <= cap) return items.join(", ");
  return `${items.slice(0, cap).join(", ")} and ${items.length - cap} more`;
}

/** Caps a comma-separated run of more than `cap` items inside a sentence (the converter's ~70-header lists), keeping
 *  the words before the list and the sentence after it. A message with no such list is returned as it is. */
export function capListsInText(text: string, cap = LIST_CAP): string {
  const parts = text.split(", ");
  if (parts.length <= cap + 1) return text;
  const last = parts[parts.length - 1];
  const m = /^([^.;:)]*)([\s\S]*)$/.exec(last);
  const tokens = [...parts.slice(0, -1), m ? m[1] : last];
  const rest = m ? m[2] : "";
  return `${tokens.slice(0, cap).join(", ")} and ${tokens.length - cap} more${rest}`;
}

/** True when the checked files' sha256 set equals the latest dataset's inputs: the same files again, so the
 *  "Replace the saved dataset?" question is skipped. */
export function sameInputHashes(
  prepared: readonly { kind: FileKind; sha256: string }[],
  meta: Pick<DatasetMeta, "inputs"> | null | undefined,
): boolean {
  if (!meta) return false;
  const saved = new Set(Object.values(meta.inputs).flatMap((i) => (i?.sha256 ? [i.sha256] : [])));
  const mine = new Set(prepared.flatMap((p) => (p.sha256 ? [p.sha256] : [])));
  if (!saved.size || !mine.size || saved.size !== mine.size) return false;
  return [...saved].every((h) => mine.has(h));
}

export interface DatasetCounts {
  students: number;
  sections: number;
  programs: number;
}

/** The body of the replace question: what is on file against what the new files hold. */
export const replaceDatasetBody = (saved: DatasetCounts, next: DatasetCounts): string =>
  `Saved: ${saved.students} students · ${saved.sections} sections · ${saved.programs} programs → New: ${next.students} · ${next.sections} · ${next.programs}. Existing runs are kept.`;

/** The first bytes of an OLE compound file (a password-protected workbook or an old .xls), never a real .xlsx zip. */
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
export const OLE_MESSAGE = "This file is password-protected or an old .xls. Remove the password or save it as .xlsx.";

export function isOleFile(head: Uint8Array): boolean {
  return head.length >= OLE_MAGIC.length && OLE_MAGIC.every((b, i) => head[i] === b);
}
