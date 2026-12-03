// Browser-side preparation of the Upload page's files for engine `validate` (also used by /run "Validate only").
// CSV and .xlsx/.xlsm files (the first sheet, the one the engine reads): PII columns are dropped here, before anything
// leaves the browser, and Andrew IDs can be pseudonymized (anonymized terms). XLSX uploads contain only selected
// cells and safe date/time formats; legacy .xls must be saved as .xlsx or .csv before upload.
// Files and the draft live in session.ts memory only (gone on reload; cleared on sign-out and term change).
import { rememberOriginalIds } from "@/lib/original-ids";
import { forgetCheck, isLatest, memory, nextRequest, noteUnchecked, schoolWorkbookFiles, uploadedFiles, type BundleExtras, type PrefilledPolicy, type UploadDraft as Draft } from "@/lib/session";
import { invalidateConvert } from "./upload-state";
import { readTermSecret, rememberTermSecret } from "@/lib/term-secret";
import type { DataMode, DatasetMeta, FileKind, FileSpec, ScheduleRow, Term, ValidateRequest } from "@/lib/types";
import { colLetter, isXlsx, listSheetNames, openXlsx, type Xlsx } from "@/lib/xlsx";
import { assertUniqueHeaders, b64, hex, ID_ALIASES, isNameHeader, isPii, normHeader, parseCsv, PII, pseudonymizer, toCsv } from "./csv";

export const KINDS: FileKind[] = ["sections", "students", "programs", "program_settings", "exemptions"];
export const MAX_BYTES = 3 * 1024 * 1024;
/** api/engine.py MAX_BODY_BYTES: the engine answers 413 to a request body (its Content-Length) larger than this. */
export const ENGINE_MAX_BODY_BYTES = 4_400_000;
/** The school_bundle request body, counted as the engine counts it (bytes of the JSON sent), must stay at or under
 *  this: 4.3 MB, below the engine's 4.4 MB, so the browser refuses first and names the files. */
export const MAX_BUNDLE_BYTES = 4_300_000;

export interface Prepared {
  kind: FileKind;
  spec: FileSpec;
  /** sha256 of the file as chosen (contract InputMeta.sha256) */
  sha256: string;
  /** original headers of columns removed in the browser */
  dropped: string[];
  /** CSV rows as sent (header first); null for spreadsheets */
  rows: string[][] | null;
  /** What the browser had to decide while reading the file (a tab picked, a text encoding assumed): shown as warnings
   *  and kept in the dataset's import report. */
  notes: string[];
}

/** A CSV's bytes as text: UTF-8 when it decodes cleanly, else Windows-1252 (what Excel writes on a PC) with a note,
 *  never the lenient decoder's U+FFFD marks in names (QA W14). The BOM is dropped. */
export function decodeCsvBytes(bytes: Uint8Array): { text: string; fallback: boolean } {
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/, ""), fallback: false };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(bytes), fallback: true };
  }
}

export const encodingNote = (name: string) =>
  `${name}: the file is not UTF-8 text, so it was read as Windows-1252 (Excel's usual CSV encoding). Check accented names; save the file as CSV UTF-8 to be sure.`;

/** The tab each slot's file is read from (QA G02), best first: a tab named exactly for the slot, then one with the
 *  slot's word in its name, then a looser hint ("Course offerings", "Waivers"). */
const TAB_FOR_KIND: Record<FileKind, { names: string[]; word: RegExp; hint: RegExp }> = {
  sections: { names: ["sections", "section"], word: /\bsections?\b/i, hint: /section|course|offering|schedule|tableau/i },
  students: { names: ["students", "student"], word: /\bstudents?\b/i, hint: /student|roster|list/i },
  programs: { names: ["programs", "program"], word: /\bprograms?\b(?!\s*settings?)/i, hint: /program|curric|core/i },
  program_settings: { names: ["program settings", "settings"], word: /\bsettings?\b/i, hint: /setting|target|advisor/i },
  exemptions: { names: ["exemptions", "exemption"], word: /\bexempt(ions?)?\b/i, hint: /exempt|exam|waiv/i },
};

/** 0 = named for the slot, 1 = has the slot's word, 2 = a looser hint, 3 = no match. */
function tabRank(name: string, kind: FileKind): number {
  const want = TAB_FOR_KIND[kind];
  if (want.names.includes(name.trim().toLowerCase().replace(/[\s_-]+/g, " "))) return 0;
  if (want.word.test(name)) return 1;
  return want.hint.test(name) ? 2 : 3;
}

/** The worksheet to read for a slot: the best-named tab for the slot's kind (the earliest among equals), else the
 *  first; with several tabs a note says which one was used and which were not read. */
export function pickSheet(names: readonly string[], kind: FileKind, fileName = ""): { sheet: string | undefined; note: string | null } {
  if (names.length <= 1) return { sheet: undefined, note: null };
  let hit: string | undefined;
  let best = 3;
  for (const n of names) {
    const rank = tabRank(n, kind);
    if (rank < best) [hit, best] = [n, rank];
  }
  const sheet = hit ?? names[0];
  const others = names.filter((n) => n !== sheet);
  const shown = others.length > 6 ? `${others.slice(0, 6).join(", ")} and ${others.length - 6} more` : others.join(", ");
  const prefix = fileName ? `${fileName}: ` : "";
  return { sheet, note: `${prefix}used tab “${sheet}”${hit ? "" : " (the first)"}; not read: ${shown}.` };
}

/** Megabytes as the engine's "larger than 4.4 MB" counts them (1,000,000 bytes), one decimal; `up` rounds up, so a
 *  total over the limit never reads as the limit itself. */
const mb = (bytes: number, up = false) => (up ? Math.ceil(bytes / 100_000) / 10 : bytes / 1_000_000).toFixed(1);
const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;

/** The school_bundle request body in bytes, as api/engine.py counts it: each workbook's base64 text and its quoted
 *  name, plus the JSON around them (at most 64 bytes a file for its slot key and field names, 128 for the request's
 *  own keys). Round 9: the room capacities edited in the app go with it (`roomOverrides`, as JSON). */
export function bundleBodyBytes(
  files: readonly { name: string; size: number }[],
  roomOverrides: readonly { room: string; seats: number }[] = [],
): number {
  const rooms = roomOverrides.length ? utf8Bytes(JSON.stringify(roomOverrides)) + 32 : 0;
  return files.reduce((n, f) => n + Math.ceil(f.size / 3) * 4 + utf8Bytes(JSON.stringify(f.name)) + 64, 128 + rooms);
}

/** The size check before a convert (QA W16): the workbooks are sent together as base64 in one request, so four files
 *  under the per-file limit can still be too much. Names the largest so the right file gets slimmed. */
export function combinedSizeProblem(
  files: readonly { name: string; size: number }[],
  limit = MAX_BUNDLE_BYTES,
  roomOverrides: readonly { room: string; seats: number }[] = [],
): string | null {
  const total = bundleBodyBytes(files, roomOverrides);
  if (total <= limit) return null;
  const largest = [...files]
    .sort((a, b) => b.size - a.size)
    .slice(0, 2)
    .map((f) => `${f.name} (${mb(f.size)} MB)`)
    .join(" and ");
  return `The school workbooks are too large to send together (${mb(total, true)} MB as sent; the limit is ${mb(limit)} MB). The largest: ${largest}. Save them with fewer tabs, or as values only, then choose them again.`;
}

async function prepare(
  kind: FileKind,
  file: File,
  pseudo: ((id: string) => Promise<string>) | null,
  mapping: Record<string, string> = {},
): Promise<Prepared> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sha256 = hex(await crypto.subtle.digest("SHA-256", bytes));
  const notes: string[] = [];
  let book: Xlsx | null = null;
  if (isXlsx(file.name)) {
    try {
      const picked = pickSheet(await listSheetNames(bytes), kind, file.name);
      if (picked.note) notes.push(picked.note);
      book = await openXlsx(bytes, picked.sheet, { sheetTitle: true }); // the rebuilt one-sheet upload keeps the tab's name
    } catch (e) {
      throw new Error(`${file.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (!book && !/\.csv$/i.test(file.name))
    throw new Error(`${file.name}: save it as .xlsx or .csv before uploading so personal data can be removed in your browser.`);

  let rows: string[][] = [];
  if (!book) {
    const decoded = decodeCsvBytes(bytes);
    if (decoded.fallback) notes.push(encodingNote(file.name));
    rows = parseCsv(decoded.text);
  }
  const names = book ? book.headers() : (rows[0] ?? []);
  const header = names.map(normHeader);
  assertUniqueHeaders(header);
  const idColumn = mapping.andrew_id ? normHeader(mapping.andrew_id) : undefined;
  const mapped = new Set(Object.values(mapping));
  let pii: (h: string) => boolean;
  if (kind === "students" || kind === "exemptions") {
    // Personal-looking headers go, except Andrew ID and (on students) Name / First / Last.
    const id = idColumn || ID_ALIASES.find((a) => header.includes(a));
    pii = (h) =>
      h !== id &&
      (ID_ALIASES.includes(h) || (isPii(h) && !mapped.has(h) && !(kind === "students" && isNameHeader(h))));
  } else {
    // `email` is kept only when it is the file's Andrew ID column (no other ID column), as the engine does.
    const otherId = header.some((h) => h !== "email" && ID_ALIASES.includes(h));
    pii = (h) => PII.has(h) && (h !== "email" || otherId);
  }
  const drop = new Set(header.flatMap((h, i) => (pii(h) ? [i] : [])));
  const dropped = [...drop].map((i) => names[i]);
  // the Andrew ID column to pseudonymize (the pii rule above never drops it)
  const ids = pseudo && (kind === "students" || kind === "exemptions") ? [idColumn, ...ID_ALIASES] : [];
  const col = ids.map((n) => header.findIndex((h, i) => !!n && h === n && !drop.has(i))).find((i) => i >= 0) ?? -1;

  if (book) {
    book.dropColumns([...drop].map(colLetter));
    if (pseudo && col >= 0) await book.mapColumn(colLetter(col), pseudo);
    return { kind, spec: { name: file.name.replace(/\.xlsm$/i, ".xlsx"), data: b64(await book.writeUpload()) }, sha256, dropped, rows: null, notes };
  }
  if (pseudo && col >= 0) {
    rows = [
      rows[0],
      ...(await Promise.all(
        rows.slice(1).map(async (r) => {
          const out = [...r];
          out[col] = await pseudo(r[col] ?? "");
          return out;
        }),
      )),
    ];
  }
  rows = rows.map((r) => r.filter((_, i) => !drop.has(i)));
  return { kind, spec: { name: file.name, data: b64(new TextEncoder().encode(toCsv(rows))) }, sha256, dropped, rows, notes };
}

/** The Upload draft (session memory); also reset here when the files are gone. */
export const draft: Draft = memory.draft;

/** ≥ MIN_SECRET hex chars; generated in this browser only. */
export function generateTermSecret(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function draftDefaults(
  _dataMode?: DataMode,
  existingSecret = "",
  _opts?: { lockSecret?: boolean },
): Pick<Draft, "pseudonymize" | "secret"> {
  void _dataMode;
  void _opts;
  return { pseudonymize: false, secret: existingSecret };
}

/** Reuse the in-tab draft or this browser's remembered secret. Never generate when `lockSecret` is set. */
export function draftFor(termId: string, dataMode?: DataMode, opts?: { lockSecret?: boolean }): Draft {
  const remembered = readTermSecret(termId);
  if (draft.termId === termId && (draft.secret || uploadedFiles.size > 0)) {
    if (!draft.secret && remembered) {
      draft.secret = remembered;
    }
    return draft;
  }
  const keepMapping = draft.termId === termId;
  const defaults = draftDefaults(dataMode, remembered || (keepMapping ? draft.secret : ""), opts);
  Object.assign(draft, {
    termId,
    mapping: keepMapping ? draft.mapping : {},
    fixes: keepMapping ? draft.fixes : [],
    ...defaults,
  });
  if (defaults.secret) rememberTermSecret(termId, defaults.secret);
  return draft;
}

/** Draft writes live here: React's compiler lint forbids writing module state from component code. */
export const updateDraft = (patch: Partial<Omit<Draft, "termId">>) => void Object.assign(draft, patch);
/** School-workbook extras live in session memory; writes stay here so the page is not a module-state writer. */
export const setBundleExtras = (extras: BundleExtras | null) => {
  memory.bundleExtras = extras;
};

/** The schedule Convert read from the Master sheet's Students tab (Andrew IDs and section keys only, no names) and
 *  the workbook it came from, for the Store panel. It is kept against the convert extras it arrived with
 *  (`setBundleExtras` runs first): session.ts drops those on sign-out and term change, and these rows go with them
 *  (a WeakMap entry on an object nothing holds any more). Gone on reload too: the panel then asks for a Convert. */
export interface ScheduleMemory {
  termId: string;
  rows: ScheduleRow[];
  /** Section keys the Students tab names that are not on the courses tab (Convert's list). */
  unknownSections: string[];
  /** Section keys the courses tab lists as TBA (no meeting time), when the converter says (round 8, F16). */
  tbaSections: string[];
  /** The Master workbook's file name. */
  sourceName: string | null;
}
const scheduleByExtras = new WeakMap<BundleExtras, ScheduleMemory>();
export const setScheduleRows = (schedule: ScheduleMemory | null) => {
  const anchor = memory.bundleExtras;
  if (!anchor) return;
  if (schedule) scheduleByExtras.set(anchor, schedule);
  else scheduleByExtras.delete(anchor);
};
export const scheduleMemoryFor = (termId: string): ScheduleMemory | null => {
  const anchor = memory.bundleExtras;
  const schedule = anchor ? scheduleByExtras.get(anchor) : undefined;
  return schedule && schedule.termId === termId ? schedule : null;
};

/** The filing of the inputs under Files, key → filed document id (auto-archive.ts archiveSchoolInputs after a Convert:
 *  slot and workbook keys; archiveTableInputs for files dropped straight into the slots: the slot kinds). Best effort
 *  and in the background; saveDatasetFrom waits a few seconds for it so the dataset's inputs can name the filed
 *  originals. A new file in a slot forgets it (forgetKind): the ids belonged to the old file. */
type Filing = Promise<Partial<Record<string, string>>>;
let filing: { termId: string; ids: Filing } | null = null;
export const setFiling = (termId: string, ids: Filing) => {
  filing = { termId, ids: ids.catch(() => ({})) };
};
export const forgetFiling = () => {
  filing = null;
};
/** One slot's filed CSV no longer matches (a program-code pick rewrote it from the same Master sheet): drop only that
 *  id and keep the workbooks', so the dataset still names the Master sheet it was read from (round 8.1). */
export const forgetFiledKind = (kind: string) => {
  if (!filing) return;
  const { termId, ids } = filing;
  filing = {
    termId,
    ids: ids.then((m) => {
      const rest = { ...m };
      delete rest[kind];
      return rest;
    }),
  };
};
/** The filed ids known within `waitMs` ({} after that; the filing itself runs on). With `start`, a filing that has
 *  not begun for this term (the direct table path) is started first. */
export async function filedInputIds(
  termId: string,
  waitMs: number,
  start?: () => Filing,
): Promise<Partial<Record<string, string>>> {
  let current = filing?.termId === termId ? filing : null;
  if (!current) {
    if (!start) return {};
    setFiling(termId, start());
    current = filing;
  }
  if (!current) return {};
  const ids = current.ids;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Partial<Record<string, string>>>((resolve) => {
    timer = setTimeout(() => resolve({}), waitMs);
  });
  try {
    return await Promise.race([ids, late]);
  } finally {
    clearTimeout(timer);
  }
}

export const forgetKind = (kind: FileKind, opts?: { sameSource?: boolean }) => {
  // a new file in the slot: the filed ids belonged to the old one. The same source re-read (a program-code pick on the
  // students CSV of the same Master sheet) keeps the workbooks' ids and drops only that slot's.
  if (opts?.sameSource) forgetFiledKind(kind);
  else forgetFiling();
  updateDraft({
    fixes: draft.fixes.filter((f) => f.file !== kind), // row numbers belong to the old file
    mapping: Object.fromEntries(Object.entries(draft.mapping).filter(([k]) => k !== kind)),
  });
};

/** A school workbook changed (round 8, U13): the slot CSVs the last convert filled, the extras and schedule rows, the
 *  check result and the convert signature are stale and go. Returns the slots emptied. The page clears its own
 *  state alongside (upload-state.ts CONVERT_STATE_CLEARED) and the snapshot (session.ts clearConvertSnapshot). A check
 *  still running on the old slots is no longer the latest request, so its answer is dropped. */
export function forgetConvert(): FileKind[] {
  // what the check and the save read from a convert: its slots, its rooms (convertedFrom) and its seed (bundleExtras);
  // a failed convert already emptied its slots and forgot the check (markConvertFailed)
  const fromConvert = memory.convertedFrom !== null || memory.bundleExtras !== null || memory.convertFailed;
  const removed = invalidateConvert(memory, uploadedFiles);
  for (const kind of removed) forgetKind(kind);
  forgetFiling();
  nextRequest();
  // 2026-11-14 (PR #132 review): the check described the slots just emptied; workbooks still staged and not converted
  // read as unsaved on their own (session.ts checkedButUnsaved). 2026-11-14 (re-review): slots filled by hand are still
  // staged, and the convert's rooms and seed went with it: unsaved until a check answers (validate's rule for a slot
  // still empty), so removing the last workbook never leaves them reading as nothing staged. 2026-11-14 (third
  // review): with no convert, nothing the check reads changed: its record still describes the slots filled by hand
  if (!uploadedFiles.size || !draft.termId) forgetCheck();
  else if (fromConvert || removed.length) noteUnchecked(draft.termId);
  return removed;
}

/** A convert filled these slots from the workbooks with this signature (upload-state.ts convertSignature). 2026-11-14
 *  (PR #132 fourth review): the stored check was of the slots before it, so it goes (Upload opened again reads none). */
export const rememberConvert = (signature: string, kinds: FileKind[]) => {
  nextRequest(); // a check that read the slots before this convert filled them is no longer the latest: its answer is dropped
  memory.validate = null;
  memory.convertedFrom = signature;
  memory.convertedKinds = kinds;
  memory.convertFailed = false;
  memory.leftOutStop = 0;
};

/** The convert reported errors (U14): nothing it produced may be built from until a workbook changes. `leftOut` = the
 *  students "Fix the Master sheet first" stopped at (0 for any other failure), kept for Build's sentence. */
export function markConvertFailed(leftOut = 0): void {
  for (const kind of memory.convertedKinds) {
    uploadedFiles.delete(kind);
    forgetKind(kind);
  }
  memory.convertedKinds = [];
  memory.convertedFrom = null;
  memory.convertFailed = true;
  memory.leftOutStop = leftOut;
  memory.validate = null;
  forgetCheck(); // the workbooks still staged read as unsaved (convertedFrom is null)
}

/** "Build without them": the rows without a program in these workbooks may be left out (round 8.1, B1). Forgotten
 *  when a workbook changes (invalidateConvert) and on sign-out (clearSession). */
export const acknowledgeLeftOut = (signature: string) => {
  memory.leftOutAckFor = signature;
};

/** "Build anyway": these workbooks' file names name another term, and Build was told to go on (round 8.1, B2). */
export const acknowledgeTermHints = (signature: string) => {
  memory.termHintAckFor = signature;
};

/** A file chosen straight into a table slot: that slot is no longer the convert's. */
export const userFilledSlot = (kind: FileKind) => {
  memory.convertedKinds = memory.convertedKinds.filter((k) => k !== kind);
};

export const setPrefilledPolicy = (policy: PrefilledPolicy) => {
  memory.prefilledPolicy = policy;
};

/** The program-code picks confirmed for this term (re-applied after every convert; saved with the dataset). */
export const setProgramPicks = (termId: string, picks: Record<string, string>) => {
  memory.programPicks = { termId, picks };
};
export const programPicksFor = (termId: string): Record<string, string> =>
  memory.programPicks?.termId === termId ? memory.programPicks.picks : {};

/** Request sequence: only the latest validate may update the page (session.ts, so clearSession drops a check still
 *  running). */
export { isLatest, nextRequest };

/** Sections + students chosen, and programs chosen or known from the term. */
export const canValidate = (term: Term) =>
  draft.termId === term.id &&
  uploadedFiles.has("sections") &&
  uploadedFiles.has("students") &&
  (uploadedFiles.has("programs") || term.programs.length > 0);

export async function buildValidate(term: Term): Promise<{ req: ValidateRequest; prepared: Prepared[] }> {
  const pairs = new Map<string, string>();
  const hash = term.dataMode === "anonymized" && draft.pseudonymize ? await pseudonymizer(draft.secret) : null;
  const pseudo = hash
    ? async (id: string) => {
        const raw = id.trim();
        const out = await hash(id);
        if (raw && out && raw.toLowerCase() !== out.toLowerCase()) pairs.set(out, raw);
        return out;
      }
    : null;
  const prepared = await Promise.all(
    KINDS.filter((k) => uploadedFiles.has(k)).map((k) =>
      prepare(k, uploadedFiles.get(k) as File, pseudo, draft.mapping[k]),
    ),
  );
  if (term.id && pairs.size) rememberOriginalIds(term.id, pairs);
  const req: ValidateRequest = { files: Object.fromEntries(prepared.map((p) => [p.kind, p.spec])) };
  if (Object.keys(draft.mapping).length) req.mapping = draft.mapping;
  if (draft.fixes.length) req.fixes = draft.fixes;
  // The term's cores on file (term.programs) go as the fallback when no programs file is in the slot, and (2026-11-05,
  // the owner's upload lifecycle rule) when the slot was filled by a convert with no Curriculum map staged: those
  // rows are the Conflict Sheets' seminar cores and the Students tab's extras alone, so the engine merges the cores
  // on file in (webapi.op_validate). A programs file chosen by hand, or a Curriculum map in the slot, is the truth.
  const convertedWithoutMap = memory.convertedKinds.includes("programs") && !schoolWorkbookFiles.has("curriculum_map");
  if (!uploadedFiles.has("programs") || convertedWithoutMap) req.fallbackPrograms = term.programs;
  const extras = memory.bundleExtras;
  if (extras?.placements && Object.keys(extras.placements).length) req.placements = extras.placements;
  if (extras?.placementGroups?.length) req.placementGroups = extras.placementGroups;
  if (extras?.softConstraints?.length) req.softConstraints = extras.softConstraints;
  // 2026-11-20 (the build plan 4): the preferences go the same way as the placements, only when there are some
  if (extras?.preferences && Object.keys(extras.preferences).length) req.preferences = extras.preferences;
  return { req, prepared };
}

/** Contract §3: version of kind K in dataset D = distinct inputs[K].sha256 among datasets uploaded up to D.
 *  `datasets` is newest first (GET …/datasets). With `extra`, counts a not-yet-uploaded file as well. */
export function inputVersion(datasets: DatasetMeta[], kind: FileKind, upTo: string | null, extra?: string): number {
  const oldest = [...datasets].reverse();
  const stop = upTo ? oldest.findIndex((d) => d.id === upTo) : oldest.length - 1;
  const shas = new Set(oldest.slice(0, stop + 1).flatMap((d) => (d.inputs[kind] ? [d.inputs[kind].sha256] : [])));
  if (extra) shas.add(extra);
  return shas.size;
}

/** "sections v3 · students v2 · exemptions v1" for a stored dataset. */
export function inputsLine(datasets: DatasetMeta[], datasetId: string): string {
  const meta = datasets.find((d) => d.id === datasetId);
  if (!meta) return "—";
  return KINDS.filter((k) => meta.inputs[k])
    .map((k) => `${k.replace("_", " ")} v${inputVersion(datasets, k, datasetId)}`)
    .join(" · ");
}
