// Last school-workbook convert, restored on Upload remount. Small JSON only — never raw CSVs or File blobs.
import type { DatasetMeta, FileKind, InputMeta, IssueAbout } from "./types";

export const CONVERT_SUMMARY_KEY = "convertSummary";
export const CONVERT_LINE_CAP = 80;
export const CONVERT_EXAMPLE_CAP = 8;
const STR = 400;
/** Room sheet rows a snapshot keeps: the same bound as the dataset's (store.ts DATASET_ROOMS_MAX, MAX_ENROLLMENT_MAX),
 *  so what is restored is exactly what saveDatasetFrom may send. */
// store.ts DATASET_ROOMS_MAX and MAX_ENROLLMENT_MAX by value: store.ts is server-only (firebase-admin), so the browser
// cannot import it. Change one, change the other.
export const SNAPSHOT_ROOMS_MAX = 2000;
const ROOM_SEATS_MAX = 100_000;

export interface ConvertWarningGroup {
  type: string;
  label: string;
  count: number;
  message: string;
  examples: string[];
  /** "error" groups are shown red and block Build (rows left out, a file that is not what its slot expects). */
  level?: "warn" | "error";
  /** 2026-11-20: what each of the group's `count` lines is about (null: an unmarked line), in order, so the lines about
   *  classes no program uses can be folded (warning-fold.ts foldGroup). Missing: the group never folds. */
  marks?: (IssueAbout | null)[];
}

/** How sure the convert was of one program code (school-workbooks.ts CodeConfidence). */
export type ProgramCodeConfidence = "exact" | "guessed" | "unknown";
const CONFIDENCE_VALUES: readonly string[] = ["exact", "guessed", "unknown"];

export interface ConvertSnapshot {
  termId: string;
  summary: string;
  quiet: boolean;
  lines: string[];
  /** 2026-11-20: what each line of `lines` is about (null: an unmarked line), the same length as `lines`; missing on a
   *  snapshot from before, and then no line folds. */
  lineAbout?: (IssueAbout | null)[];
  groups: ConvertWarningGroup[];
  detectedPrograms: string[];
  programMap: Record<string, string>;
  /** The convert's confidence per code, so a guessed code still waits for a pick when the page is opened again. */
  programMapConfidence: Record<string, ProgramCodeConfidence>;
  unknownTracks: string[];
  programOptions: string[];
  /** Term words the convert found and where ("Master sheet file name" → "Spring 2025"), so the "another term?"
   *  notice and Build's question survive the page being opened again (round 8.1, B2). */
  termHints: TermHint[];
  /** Round 11: the Room capacity sheet's rows, for Dataset.rooms. Kept with the snapshot because Build skips the
   *  reconvert when the staged workbooks are the ones the slots came from, and would otherwise save a dataset without
   *  the rooms after a page change (sheet-only rooms gone from the Rooms page, a moved section's limit changed). */
  rooms?: { room: string; seats: number }[];
  /** 2026-11-05: the Room capacity workbook `rooms` came from (its file name), kept so the dataset saved after a page
   *  change still tells the server to make them the workspace's rooms on file. Missing when the rooms were reused
   *  from the rooms on file (the store is then left alone). */
  roomsFile?: string;
}

export interface TermHint {
  source: string;
  text: string;
}

const INPUT_ORDER: FileKind[] = ["sections", "students", "programs", "program_settings", "exemptions"];
const INPUT_LABEL: Record<FileKind, string> = {
  sections: "section row(s)",
  students: "student(s)",
  programs: "program-core row(s)",
  program_settings: "program setting(s)",
  exemptions: "exemption(s)",
};

function clip(value: unknown, max = STR): string {
  return String(value ?? "").slice(0, max);
}

function stringList(value: unknown, cap: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (out.length >= cap) break;
    const s = clip(item);
    if (s) out.push(s);
  }
  return out;
}

function stringMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const key = clip(k, 40);
    if (key) out[key] = clip(v, 40);
  }
  return out;
}

function confidenceMap(value: unknown): Record<string, ProgramCodeConfidence> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, ProgramCodeConfidence> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 200)) {
    const key = clip(k, 40);
    if (key && typeof v === "string" && CONFIDENCE_VALUES.includes(v)) out[key] = v as ProgramCodeConfidence;
  }
  return out;
}

/** At most 20 {source, text} pairs of short strings; anything else is dropped. */
function termHintList(value: unknown): TermHint[] {
  if (!Array.isArray(value)) return [];
  const out: TermHint[] = [];
  for (const item of value) {
    if (out.length >= 20) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const h = item as Record<string, unknown>;
    const source = clip(h.source, 80);
    const text = clip(h.text, 40);
    if (source && text) out.push({ source, text });
  }
  return out;
}

/** At most SNAPSHOT_ROOMS_MAX {room, seats} rows as store.ts accepts them (a named room, whole seats from 1 to
 *  100,000); anything else is dropped; undefined when none are left, so a convert without a sheet keeps no key. */
function roomList(value: unknown): { room: string; seats: number }[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: { room: string; seats: number }[] = [];
  for (const item of value) {
    if (out.length >= SNAPSHOT_ROOMS_MAX) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    const room = clip(r.room, 80).trim();
    const seats = r.seats;
    if (room && typeof seats === "number" && Number.isInteger(seats) && seats >= 1 && seats <= ROOM_SEATS_MAX) out.push({ room, seats });
  }
  return out.length ? out : undefined;
}

function parseGroup(value: unknown): ConvertWarningGroup | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const g = value as Record<string, unknown>;
  const type = clip(g.type, 80);
  const label = clip(g.label, 120);
  const message = clip(g.message, STR);
  const count = Number(g.count);
  if (!type || !label || !Number.isFinite(count)) return null;
  return {
    type,
    label,
    count: Math.max(0, Math.min(Math.trunc(count), 100_000)),
    message,
    examples: stringList(g.examples, CONVERT_EXAMPLE_CAP),
    ...(g.level === "error" || type === "error" ? { level: "error" as const } : {}),
    ...(marksOf(g.marks, count) ?? {}),
  };
}

/** warning-fold.ts parseAbout, by value: this file has no runtime imports (convert-snapshot.test.mjs loads it as it
 *  is), so the rule is written out here and warning-fold.test.mjs checks that the two agree. Change one, change the
 *  other. */
const ABOUT_KINDS: readonly string[] = ["tba", "units", "room_unknown", "no_meeting"];
export function snapshotAbout(v: unknown): IssueAbout | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const a = v as Record<string, unknown>;
  if (typeof a.kind !== "string" || !ABOUT_KINDS.includes(a.kind)) return undefined;
  const text = (x: unknown, max: number) => (typeof x === "string" && x.trim() && x.length <= max ? x : undefined);
  const section = text(a.section, 60);
  const room = text(a.room, 80);
  const keys = Array.isArray(a.sections) ? a.sections.map((k) => text(k, 60)) : [];
  const sections = keys.length && keys.length <= 50 && keys.every((k) => k !== undefined) ? (keys as string[]) : undefined;
  return {
    kind: a.kind as IssueAbout["kind"],
    ...(section ? { section } : {}),
    ...(room ? { room } : {}),
    ...(sections ? { sections } : {}),
  };
}
const parseAbout = snapshotAbout;

/** A group's or the lines' marks as stored: kept only when there is exactly one per line and at most MARKS_MAX of
 *  them, each read by parseAbout (null for an unmarked line); otherwise none, and nothing folds. */
const MARKS_MAX = 2000;
function aboutList(value: unknown, length: number): (IssueAbout | null)[] | undefined {
  if (!Array.isArray(value) || value.length !== length || length > MARKS_MAX) return undefined;
  return value.map((m) => parseAbout(m) ?? null);
}
function marksOf(value: unknown, count: number): { marks: (IssueAbout | null)[] } | undefined {
  const marks = aboutList(value, count);
  return marks ? { marks } : undefined;
}

/** A group that blocks Build (its rows were left out, or the file is not what its slot expects): shown red. */
export const isErrorGroup = (g: Pick<ConvertWarningGroup, "type" | "level">): boolean =>
  g.level === "error" || g.type === "error";

/** Drop unknown fields and cap lists so sessionStorage stays small and safe to rehydrate. */
export function parseConvertSnapshot(raw: unknown, termId: string): ConvertSnapshot | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (clip(o.termId, 64) !== termId) return null;
  const summary = clip(o.summary, 500);
  if (!summary) return null;
  const rooms = roomList(o.rooms);
  const roomsFile = rooms ? clip(o.roomsFile, 200) : "";
  const groups: ConvertWarningGroup[] = [];
  if (Array.isArray(o.groups)) {
    for (const g of o.groups) {
      if (groups.length >= 20) break;
      const parsed = parseGroup(g);
      if (parsed) groups.push(parsed);
    }
  }
  // the marks go with the lines, one each, cut where the lines are cut; a list of marks of another length keeps none
  const marked = Array.isArray(o.lines) && Array.isArray(o.lineAbout) && o.lineAbout.length === o.lines.length;
  const lines: string[] = [];
  const abouts: (IssueAbout | null)[] = [];
  for (const [i, item] of (Array.isArray(o.lines) ? o.lines : []).entries()) {
    if (lines.length >= CONVERT_LINE_CAP) break;
    const line = clip(item);
    if (!line) continue;
    lines.push(line);
    abouts.push(marked ? (parseAbout((o.lineAbout as unknown[])[i]) ?? null) : null);
  }
  const lineAbout = marked ? abouts : undefined;
  return {
    termId,
    summary,
    quiet: o.quiet === true,
    lines,
    ...(lineAbout ? { lineAbout } : {}),
    groups,
    detectedPrograms: stringList(o.detectedPrograms, 40),
    programMap: stringMap(o.programMap),
    programMapConfidence: confidenceMap(o.programMapConfidence),
    unknownTracks: stringList(o.unknownTracks, 40),
    programOptions: stringList(o.programOptions, 40),
    termHints: termHintList(o.termHints),
    ...(rooms ? { rooms } : {}),
    ...(roomsFile ? { roomsFile } : {}),
  };
}

/** After a reload the snapshot restores words only (counts, warnings, the program map); the files are gone (U21). */
export const RELOAD_BANNER = "Files from before the reload are gone; choose them again to build.";

export function convertNote(snap: ConvertSnapshot, slotsFilled: boolean): string {
  if (slotsFilled) {
    return snap.quiet
      ? `Converted: ${snap.summary}.`
      : `Converted: ${snap.summary}. Press Build schedule, or read the notes below first.`;
  }
  return `Last convert: ${snap.summary}. ${RELOAD_BANNER}`;
}

export function summaryFromInputs(inputs: Partial<Record<FileKind, InputMeta>> | undefined): string | null {
  if (!inputs) return null;
  const parts: string[] = [];
  for (const kind of INPUT_ORDER) {
    const meta = inputs[kind];
    if (!meta) continue;
    const n = Number(meta.rows);
    if (!Number.isFinite(n)) continue;
    parts.push(`${n.toLocaleString("en-US")} ${INPUT_LABEL[kind]}`);
  }
  return parts.length ? parts.join(" · ") : null;
}

export function snapshotFromDataset(termId: string, meta: DatasetMeta): ConvertSnapshot | null {
  const summary = summaryFromInputs(meta.inputs);
  if (!summary) return null;
  return {
    termId,
    summary,
    quiet: true,
    lines: [],
    groups: [],
    detectedPrograms: [],
    programMap: {},
    programMapConfidence: {},
    unknownTracks: [],
    programOptions: [],
    termHints: [],
  };
}

export function datasetConvertNote(snap: ConvertSnapshot): string {
  return `Last saved dataset is on file: ${snap.summary}. Press Build schedule to use it, or drop school files to replace it.`;
}
