// Per-tab workflow state. Ids live in sessionStorage (survive reload); raw files and the latest
// validate result live in module memory only (gone on reload; the Upload page re-prompts). Never put
// raw files in storage. The last convert summary is small JSON (counts, warning lines, program map).
import { useSyncExternalStore } from "react";
import { clearOriginalIds } from "./original-ids";
import { clearTermSecrets } from "./term-secret";
import type { HeldRunEvents } from "./run-events";
import {
  CONVERT_SUMMARY_KEY,
  parseConvertSnapshot,
  type ConvertSnapshot,
} from "./convert-snapshot";
import type {
  AuditEvent,
  ColumnMapping,
  FileKind,
  PlacementGroup,
  RowFix,
  SchoolWorkbookKey,
  SoftConstraint,
  ValidateResult,
  Version,
} from "./types";

// ackWarnings = JSON string[]; uid = the Firebase account this tab's state belongs to (bindSession)
// justBuilt = "1" after Build schedule navigates to Results (one-shot success banner)
// convertSummary = last school-workbook convert (counts / warnings / program map; no CSVs)
export type SessionKey = "termId" | "runId" | "versionId" | "ackWarnings" | "uid" | "justBuilt" | "programFilter" | "convertSummary";
const KEYS: SessionKey[] = ["termId", "runId", "versionId", "ackWarnings", "justBuilt", "programFilter", CONVERT_SUMMARY_KEY]; // cleared by clearSession (not uid)

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((fn) => fn());
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

export function getSessionValue(key: SessionKey): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null; // storage blocked
  }
}

export function setSessionValue(key: SessionKey, value: string | null): void {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch {
    /* storage blocked: the value just won't survive a reload */
  }
  notify();
}

/** Reactive read; null during server render and before hydration. */
export function useSessionValue(key: SessionKey): string | null {
  return useSyncExternalStore(subscribe, () => getSessionValue(key), () => null);
}

/** Raw uploaded files by slot (memory only). */
export const uploadedFiles = new Map<FileKind, File>();

/** Staged school workbooks (memory only). Survives sidebar navigation; gone on reload. */
export const schoolWorkbookFiles = new Map<SchoolWorkbookKey, File>();

/** Upload-page choices that are not files (column mappings, row fixes, pseudonymization and its typed secret). */
export interface UploadDraft {
  termId: string | null;
  mapping: Partial<Record<FileKind, ColumnMapping>>;
  fixes: RowFix[];
  pseudonymize: boolean;
  secret: string;
}
const emptyDraft = (): UploadDraft => ({ termId: null, mapping: {}, fixes: [], pseudonymize: false, secret: "" });

/** Memory-only values: the latest validate result (/upload -> /run), the Upload draft, and Review's version
 *  list and audit log per "termId/runId". `draft` is reset in place, so references to it stay valid. */
/** Placement / OR / avoid-if extras from the last school-workbook convert. Memory only. */
export interface BundleExtras {
  placements?: Record<string, Record<string, string>>;
  placementGroups?: PlacementGroup[];
  softConstraints?: SoftConstraint[];
  /** 2026-11-20 (the build plan 4): the students' preferences the convert read (only the rows the build may use). */
  preferences?: Record<string, string[]>;
}

/** What Build does with section letters already in the Master sheet's Students tab (round 8, F03): keep them as
 *  locked placements (the office's own), or ignore them and section afresh. */
export type PrefilledPolicy = "keep" | "resection";

export const memory: {
  validate: ValidateResult | null;
  draft: UploadDraft;
  /** Review's lists per run: the versions, and per student (PR Q) the student's events with `at` = the newest version
   *  number that answer has caught up with. */
  reviewLists: Map<string, { versions: Version[] | null; audit: Map<string, { events: AuditEvent[]; at: number }> }>;
  /** PR Q: the run events Results and Exports show, held across pages and versions (run-events.ts). */
  runEvents: HeldRunEvents | null;
  bundleExtras: BundleExtras | null;
  convertSnapshot: ConvertSnapshot | null;
  convertRawStudents: string | null;
  /** upload-state.ts convertSignature() of the workbooks the slot CSVs came from; null = none, or stale (U13). */
  convertedFrom: string | null;
  /** The table slots the last convert filled: a changed workbook empties exactly these. */
  convertedKinds: FileKind[];
  /** The last convert failed: Build stays off until a workbook changes (U14). */
  convertFailed: boolean;
  /** The students "Fix the Master sheet first" stopped at, for Build's sentence after a page change; 0 otherwise. */
  leftOutStop: number;
  /** convertSignature() of the workbooks whose rows without a program were agreed to be left out (round 8.1). */
  leftOutAckFor: string | null;
  /** convertSignature() of the workbooks whose file names name another term, built anyway (round 8.1). */
  termHintAckFor: string | null;
  prefilledPolicy: PrefilledPolicy;
  /** Program-code picks confirmed on Upload for one term (raw code → program); re-applied after every convert. */
  programPicks: { termId: string; picks: Record<string, string> } | null;
  /** 2026-11-08 (PR #131 test report): the files on Upload in this tab, for one term: `fingerprint` = a check of them
   *  with no errors (datasetFingerprint); null = staged but not this term's saved data, whatever they are (the check
   *  found errors or could not read a file, a slot is still empty, or a convert just filled the slots and its check
   *  has not answered). No record = nothing staged to warn about. 2026-11-14 (PR #132 review): what this tab saved or
   *  kept is remembered apart (resolvedChecks), so a check that fails or is cleared never forgets it. 2026-11-14
   *  (re-review): an edit (a file, a mapping, a fix, a pick, a workbook) makes it null until its check answers, and an
   *  engine or network failure leaves it null; only a re-check of the same files keeps what was known. */
  checkedData: { termId: string; fingerprint: string | null } | null;
} = {
  validate: null,
  draft: emptyDraft(),
  reviewLists: new Map(),
  runEvents: null,
  bundleExtras: null,
  convertSnapshot: null,
  convertRawStudents: null,
  convertedFrom: null,
  convertedKinds: [],
  convertFailed: false,
  leftOutStop: 0,
  leftOutAckFor: null,
  termHintAckFor: null,
  prefilledPolicy: "keep",
  programPicks: null,
  checkedData: null,
};

/** Survives React Strict Mode remount (sessionStorage alone is cleared too early if take() deletes it). */
let justBuiltLatch = false;

/** Set before navigating to /results from Build schedule. */
export function markScheduleJustBuilt(): void {
  justBuiltLatch = true;
  setSessionValue("justBuilt", "1");
}

/** True when Build schedule just finished (does not clear — call clearScheduleJustBuilt after showing). */
export function takeScheduleJustBuilt(): boolean {
  return justBuiltLatch || getSessionValue("justBuilt") === "1";
}

export function clearScheduleJustBuilt(): void {
  justBuiltLatch = false;
  setSessionValue("justBuilt", null);
}

/** 2026-11-14 (PR #132 review): per term, the fingerprint this tab last saved from Upload, and those it kept unsaved on
 *  purpose since (Cancel at "Replace the saved dataset?"). Kept apart from the check, so a check that fails or is
 *  cleared (a file removed and put back, a wrong column undone) never forgets what was saved. A save replaces the set
 *  and a Cancel adds to it, so a Cancel never overwrites what was saved (2026-11-14, re-review: the saved files put
 *  back after a Cancel read as unsaved), and files saved before a later save are not the saved data any more.
 *  2026-11-14 (PR #132 third review): with the dataset they were saved as or kept beside (the id createDataset
 *  returned; the term's latest dataset a Cancel kept). A term whose latest dataset is another one (a save from another
 *  tab or a colleague, or a save whose answer was lost) has none of them as its saved data; a derived dataset never
 *  becomes the latest (store.ts createDataset), so a build leaves it as it is. */
const resolvedChecks = new Map<string, { datasetId: string; fingerprints: Set<string> }>();

/** Request sequence: only the latest Upload check may note what it found or update the page. 2026-11-14 (PR #132
 *  re-review): kept here, so clearSession drops a check still running for the term or account just forgotten. */
let requestSeq = 0;
export const nextRequest = () => ++requestSeq;
export const isLatest = (n: number) => n === requestSeq;

/** A fingerprint of what Upload's save sends createDataset: the checked dataset with the convert's rooms merged in,
 *  and the Master seed rows (sha256 of their JSON; the same check again reads the same). 2026-11-14 (PR #132 review):
 *  the store's id covers the seed and the rooms too, so a corrected section letter or a changed room with the same
 *  tables is a new dataset here as well. Upload's check and its save both use it, so the two agree. */
export async function datasetFingerprint(saved: { dataset: unknown; masterSeed: readonly unknown[] | undefined }): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify({ dataset: saved.dataset, masterSeed: saved.masterSeed ?? [] }));
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A check with no errors of the files on Upload for `termId`. */
export function noteChecked(termId: string, fingerprint: string): void {
  memory.checkedData = { termId, fingerprint };
  notify();
}

/** Files staged on Upload for `termId` that no check with no errors describes: unsaved until one does. */
export function noteUnchecked(termId: string): void {
  memory.checkedData = { termId, fingerprint: null };
  notify();
}

/** Nothing staged to check, or the slots a convert filled were emptied: the check has nothing to warn about. */
export function forgetCheck(): void {
  memory.checkedData = null;
  notify();
}

/** The check `fingerprint` was saved from this tab as `datasetId`, or (`kept`) kept unsaved on purpose beside the
 *  latest dataset `datasetId`: Build no longer warns about it while that dataset is the term's latest. A save is the
 *  term's saved data from now on; a keep adds to what this tab saved as that dataset, never replaces it. */
export function noteResolved(termId: string, fingerprint: string, datasetId: string, kept = false): void {
  const prior = resolvedChecks.get(termId);
  if (kept && prior?.datasetId === datasetId) prior.fingerprints.add(fingerprint);
  else resolvedChecks.set(termId, { datasetId, fingerprints: new Set([fingerprint]) });
  notify();
}

/** 2026-11-08 (PR #131 test report: Convert only, then 02 Build read "No checked files yet"): files on Upload in this
 *  tab for `termId` that are not the term's saved data: checked with no errors but neither saved nor kept unsaved on
 *  purpose, staged with errors or a slot still empty, or (2026-11-14, PR #132 review) workbooks staged but not
 *  converted or whose convert failed. Build and the Dashboard then say so and do not build from the term's saved
 *  dataset. Convert only checks without saving; Open Build settings or Build schedule on Upload saves. 2026-11-14
 *  (PR #132 third review): `latestDatasetId` = the term's latest dataset, the one Build builds from: files saved or
 *  kept beside another one are not it. */
export function checkedButUnsaved(termId: string, latestDatasetId: string | null): boolean {
  // every workbook change empties convertedFrom (forgetConvert), and so does a failed convert (markConvertFailed)
  if (memory.draft.termId === termId && schoolWorkbookFiles.size > 0 && memory.convertedFrom === null) return true;
  const c = memory.checkedData;
  if (!c || c.termId !== termId) return false;
  const r = resolvedChecks.get(termId);
  return c.fingerprint === null || !r || r.datasetId !== latestDatasetId || !r.fingerprints.has(c.fingerprint);
}

/** checkedButUnsaved that draws the page again when a check from Upload lands after the page drew (2026-11-14, PR
 *  #132 review: Convert only, then 02 Build before the check answered, left Build on the older dataset). */
export function useCheckedButUnsaved(termId: string, latestDatasetId: string | null): boolean {
  return useSyncExternalStore(subscribe, () => checkedButUnsaved(termId, latestDatasetId), () => false);
}

/** Sign-out and term change: forget everything. */
export function clearSession(): void {
  for (const key of KEYS) {
    try {
      sessionStorage.removeItem(key);
    } catch {
      /* storage blocked */
    }
  }
  requestSeq++; // a check still running belongs to the term or account just forgotten: its answer is dropped
  uploadedFiles.clear();
  schoolWorkbookFiles.clear();
  memory.validate = null;
  memory.checkedData = null;
  resolvedChecks.clear();
  memory.bundleExtras = null;
  memory.convertSnapshot = null;
  memory.convertRawStudents = null;
  memory.convertedFrom = null;
  memory.convertedKinds = [];
  memory.convertFailed = false;
  memory.leftOutStop = 0;
  memory.leftOutAckFor = null;
  memory.termHintAckFor = null;
  memory.prefilledPolicy = "keep";
  memory.programPicks = null;
  memory.reviewLists.clear();
  memory.runEvents = null;
  Object.assign(memory.draft, emptyDraft());
  notify();
}

/** Persist the last convert summary for this term (memory + sessionStorage). */
export function saveConvertSnapshot(snap: ConvertSnapshot, rawStudentsCsv?: string | null): void {
  const clean = parseConvertSnapshot(snap, snap.termId) ?? snap;
  memory.convertSnapshot = clean;
  if (rawStudentsCsv !== undefined) memory.convertRawStudents = rawStudentsCsv;
  setSessionValue(CONVERT_SUMMARY_KEY, JSON.stringify(clean));
}

/** A workbook changed or a convert failed: the summary no longer describes the files on screen (round 8, U13). */
export function clearConvertSnapshot(): void {
  memory.convertSnapshot = null;
  memory.convertRawStudents = null;
  setSessionValue(CONVERT_SUMMARY_KEY, null);
}

/** Restore a convert summary for this term. Memory first (sidebar nav), then sessionStorage (reload). */
export function loadConvertSnapshot(termId: string): ConvertSnapshot | null {
  if (memory.convertSnapshot?.termId === termId) return memory.convertSnapshot;
  const raw = getSessionValue(CONVERT_SUMMARY_KEY);
  if (!raw) return null;
  try {
    const parsed = parseConvertSnapshot(JSON.parse(raw), termId);
    if (parsed) memory.convertSnapshot = parsed;
    return parsed;
  } catch {
    return null;
  }
}

/** First thing on every auth change: this tab's state belongs to one account. Any other account, or none (a sign-out
 *  in another tab, a disabled account), wipes it, files and the pseudonymization secret included. The owner is kept in
 *  sessionStorage, so a reload by the same person keeps the selected term and run. */
export function bindSession(uid: string | null): void {
  const prev = getSessionValue("uid");
  if (prev === uid) return;
  clearSession();
  // the secret and the original-ID map re-identify students; they belong to the account that typed them, in this
  // tab, so leaving a known account sweeps this tab's copies. The device copies an older build left (localStorage)
  // are in the first reader's own record by now and out of the next account's reach (2026-10-31, round 2 H,
  // legacy-copies.ts); they are not swept here: a machine-generated secret nobody wrote down may have no other copy,
  // so they go only once the person confirms saving it (term-secret.ts). A fresh tab (prev null) holds nothing
  if (prev !== null) {
    clearTermSecrets();
    clearOriginalIds();
  }
  setSessionValue("uid", uid);
}
