// Pure (round 10, stream V): versions read like git. What History, its Log tab and the change-log workbook share:
// every version's parent link (the version before it in its run, or for a run's v1 the version it was built or copied
// from, `run.source`), the words for a version's kind and for a settings change, and the files' rows. No DOM, no
// Firestore: the History page and the server's change-log reader (version-log.ts) both import it, and node --test
// loads it.
import type { CsvValue } from "./csv";
import { plainWords } from "./event-words";
import { parseExemptRuleKey } from "./final-check";
import { versionKindWords } from "./review-words";
import type { AuditAction, AuditEvent, ChangeLogData, Run, TermLogRun, TermLogVersion, Version, VersionKind, VersionRef } from "./types";

/** The newest runs the log and the change log cover (version-log.ts reads them). */
export const LOG_RUNS = 30;
/** The change log's caps (V5): the newest versions, the change rows, the versions diffed from their placements (a
 *  build, restore, undo or imported sheet: 2 version reads each at most), the uploads (looked for among at most
 *  CHANGELOG_UPLOADS_SCAN datasets, derived ones skipped) and the settings rows of all three kinds together. A cap hit
 *  says `truncated`, and the About sheet says which caps there are. Round 10 (integration): the worst case per download
 *  is about CHANGELOG_READS_MAX document reads (CHANGELOG_READS_MAX's own comment adds it up). */
export const CHANGELOG_VERSIONS_MAX = 300;
/** Round 10 review: the answer is one JSON body, which must stay under the 4.5 MB a Vercel function may send. With
 *  every cap hit and long fields it is about 3.8 MB at 12,000 rows (a test pins it under 4 MB); 20,000 rows went over
 *  the limit after the export was already recorded. */
export const CHANGELOG_ROWS_MAX = 12_000;
export const CHANGELOG_DIFFS_MAX = 100;
export const CHANGELOG_UPLOADS_MAX = 100;
export const CHANGELOG_UPLOADS_SCAN = 200;
export const CHANGELOG_SETTINGS_MAX = 200;
/** The most document reads one change-log download can cost (round 10, integration; a test pins it): the runs (30);
 *  the versions, 300 kept plus the merge's look-ahead (each run's unread rest of its last chunk is at most what it
 *  gave plus its first share, the shares adding up to at most 330; and one boundary read per run: 300 + 630 + 30, on
 *  30 runs whose versions interleave in time); the diffs (2 reads each: 200); the uploads scan (201) and the settings rows (201); the head run when it is older than
 *  the newest 30 (1); the sign-in, the term and the record (about 10). A term of ordinary size reads a few hundred. */
export const CHANGELOG_READS_MAX = 30 + 960 + 2 * CHANGELOG_DIFFS_MAX + (CHANGELOG_UPLOADS_SCAN + 1) + (CHANGELOG_SETTINGS_MAX + 1) + 1 + 10;
/** The two files that cover the whole term rather than one run (History names them so). */
export const TERM_FILES: readonly string[] = ["change_log.xlsx", "term_log.csv"];

/** The version a version was made from (V1): the one before it in its run, or for a run's v1 the version it was built
 *  on or copied from (a rebuild's or a restore's `run.source`). null for the first build of a term, which has nothing
 *  before it. */
export function parentRef(run: Pick<Run, "id" | "source">, v: Pick<Version, "number" | "parentVersionId">): VersionRef | null {
  if (v.parentVersionId) return { runId: run.id, versionId: v.parentVersionId };
  return v.number === 1 && run.source ? { runId: run.source.runId, versionId: run.source.versionId } : null;
}

/** A version's kind in words (round 9, production label rule: plain event words, never "batch" or "reimport"). A batch
 *  is "Change" unless Ask made it (review-words.versionKindWords: "Ask change", "Ask change undone"); a staff swap or a
 *  requirement drop is a batch too (round 9 review). History's version list, its Log tab and the change log. */
export const VERSION_KIND_WORDS: Record<VersionKind, string> = {
  engine: "Built",
  move: "Move",
  drop: "Drop",
  add: "Add",
  swap: "Swap",
  override: "Exemption overridden",
  lock: "Lock",
  unlock: "Unlock",
  reimport: "Imported sheet",
  restore: "Restored",
  undo: "Undo",
  batch: "Change",
  withdrawals: "Withdrawals applied",
};
/** The tag on an approved change saved on the FINAL run (round 10, A9; V6). */
export const FINAL_AMENDED = "FINAL amended";

/** "Built", "Ask change", … for a log row. */
export const logKindWords = (v: Pick<TermLogVersion, "kind" | "via" | "revertOf">): string => versionKindWords(v, VERSION_KIND_WORDS);

/** Where a log row came from, in words: "v2" in its own run, "Run #1 v3" for a run's v1 (its source), "—" for the
 *  term's first build. A source version that isn't on the page still names its run. */
export function parentWords(
  v: Pick<TermLogVersion, "runId" | "number" | "parentVersionId">,
  runs: ReadonlyMap<string, Pick<TermLogRun, "id" | "number" | "source">>,
  versions: readonly Pick<TermLogVersion, "id" | "runId" | "number">[],
): string {
  const run = runs.get(v.runId);
  const p = run ? parentRef(run, v) : v.parentVersionId ? { runId: v.runId, versionId: v.parentVersionId } : null;
  if (!p) return "—";
  const n = versions.find((x) => x.runId === p.runId && x.id === p.versionId)?.number;
  if (p.runId === v.runId) return `v${n ?? v.number - 1}`;
  const rn = runs.get(p.runId)?.number;
  return `${rn ? `Run #${rn}` : "an older run"}${n ? ` v${n}` : ""}`;
}

/** "1 changed · 2 added", "no placement changed": a version's counts against its parent. */
export function countsWords(c: TermLogVersion["diffCounts"] | null | undefined): string {
  const parts = c ? ([["changed", c.changed], ["added", c.added], ["removed", c.removed]] as const).filter(([, x]) => x > 0).map(([w, x]) => `${x.toLocaleString("en-US")} ${w}`) : [];
  return parts.length ? parts.join(" · ") : "no placement changed";
}

// ---------- settings changes (round 10, K5 writes them; V6 shows them) ----------
/** The audit actions History's "Settings changes" filter shows and the change log's Settings sheet lists. */
export const SETTINGS_AUDIT_ACTIONS = [
  "room_capacity_changed",
  "room_removed",
  "section_max_changed",
  "section_room_changed",
  "room_decision_accepted",
  "room_decision_revoked",
  "term_settings_changed",
] as const satisfies readonly AuditAction[];
export const isSettingsChange = (action: string): boolean => (SETTINGS_AUDIT_ACTIONS as readonly string[]).includes(action);

const FIELD_WORDS: Record<string, string> = {
  settingsDefaults: "Build settings",
  unitTargets: "Unit targets",
  programRecipients: "Email To/CC",
  advisorEmails: "Advisor emails",
  secretVerifier: "Shared secret",
  // 2026-11-20 (the owner, either-or exemptions): the saved answers, one per program and either-or cell
  exemptRules: "Exempt answers",
};
/** A saved exempt answer's key in words: "MSISPM|90-707;90-711;90-777" -> "MSISPM 90-707 or 90-711 or 90-777". */
const exemptKeyWords = (key: string): string => {
  const cell = parseExemptRuleKey(key);
  return cell ? `${cell.program} ${cell.courses.join(" or ")}` : key;
};
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const programsOf = (v: unknown): string[] => {
  const p = (v as { programs?: unknown } | null)?.programs;
  return Array.isArray(p) ? p.filter((x): x is string => typeof x === "string") : [];
};

/** One settings change in words, from the row stream K writes (K5): a room's capacity (meta {room, before, after},
 *  workspace-wide), a section's max (meta {section, before, after}, this term) or the term's settings (meta {fields,
 *  and the changed programs per field}). null before or after = the uploaded number. */
export function settingsChange(e: Pick<AuditEvent, "action" | "meta">): { what: string; change: string; detail: string } {
  const m = e.meta ?? {};
  switch (e.action) {
    case "room_capacity_changed": {
      const seats = (x: unknown) => (typeof x === "number" ? `${x} seats` : "the room sheet's number");
      // 2026-11-05: a change made through Ask (a typed room edit or the Room capacity workbook) says so, as an Ask
      // change to the schedule does
      return { what: "Room capacity", change: `${text(m.room) || "A room"}: ${seats(m.before)} → ${seats(m.after)}`, detail: m.via === "ask" ? "Every term of this workspace · via Ask" : "Every term of this workspace" };
    }
    // 2026-11-05: a room taken off the workspace's rooms on file (meta {room, onFile, saved}: the seats it had on file
    // and the saved capacity cleared with it, null for none)
    case "room_removed": {
      const had = [typeof m.onFile === "number" ? `${m.onFile} seats on file` : "", typeof m.saved === "number" ? `saved capacity ${m.saved}` : ""].filter(Boolean).join(", ");
      return { what: "Room removed", change: `${text(m.room) || "A room"}: taken off the rooms on file${had ? ` (${had})` : ""}`, detail: "Every term of this workspace" };
    }
    case "section_max_changed": {
      const max = (x: unknown) => (typeof x === "number" ? `max ${x}` : "the uploaded max");
      return { what: "Section max", change: `${text(m.section) || "A section"}: ${max(m.before)} → ${max(m.after)}`, detail: "This term" };
    }
    // round 11: a section moved to another room (meta {section, before, after}; null = the uploaded room)
    case "section_room_changed": {
      const room = (x: unknown) => text(x) || "the uploaded room";
      return { what: "Section room", change: `${text(m.section) || "A section"}: ${room(m.before)} → ${room(m.after)}`, detail: "This term" };
    }
    // PR 4b-1: one meeting's room decision (meta {decision, section, meeting, from, to, action}; action "accepted",
    // "revoked", or "reopened" when one it depended on was revoked)
    case "room_decision_accepted":
    case "room_decision_revoked": {
      const how = m.action === "reopened" ? "reopened (a decision it depended on was revoked)" : m.action === "revoked" ? "revoked" : "accepted";
      const verb = e.action === "room_decision_accepted" ? "moves" : "back";
      const rooms = e.action === "room_decision_accepted" ? `${text(m.from) || "its room"} → ${text(m.to) || "another room"}` : `${text(m.to) || "the decided room"} → ${text(m.from) || "its room"}`;
      return { what: "Room decision", change: `${text(m.meeting) || text(m.section) || "A meeting"} ${verb}: ${rooms}`, detail: `This term · ${how}` };
    }
    case "term_settings_changed": {
      const fields = Array.isArray(m.fields) ? m.fields.filter((f): f is string => typeof f === "string") : [];
      const words = fields.map((f) => {
        const programs = f === "exemptRules" ? programsOf(m[f]).map(exemptKeyWords) : programsOf(m[f]);
        return `${FIELD_WORDS[f] ?? plainWords(f)}${programs.length ? ` (${programs.join(", ")})` : ""}`;
      });
      return { what: "Term settings", change: words.length ? words.join(" · ") : "Settings", detail: "This term" };
    }
    default:
      return { what: plainWords(String(e.action)), change: "", detail: "" };
  }
}

// ---------- the Log tab's CSV (V4) ----------
export const LOG_CSV_HEADER = ["when", "run", "version", "what", "who", "made_from", "changed", "added", "removed", "reason", "final_amended"];

/** One CSV row per version shown (times as stored, ISO UTC): what History's Log tab lists, filters applied. */
export function logCsvRows(
  shown: readonly TermLogVersion[],
  runs: ReadonlyMap<string, Pick<TermLogRun, "id" | "number" | "source">>,
  all: readonly Pick<TermLogVersion, "id" | "runId" | "number">[] = shown,
): CsvValue[][] {
  return shown.map((v) => [
    v.createdAt,
    v.runNumber,
    v.number,
    logKindWords(v),
    v.actor,
    parentWords(v, runs, all),
    v.diffCounts?.changed ?? 0,
    v.diffCounts?.added ?? 0,
    v.diffCounts?.removed ?? 0,
    v.reason,
    v.amendsFinal ? "yes" : "",
  ]);
}

// ---------- the change-log workbook (V5) ----------
export interface Sheet {
  name: string;
  header: string[];
  rows: (string | number | boolean | null | undefined)[][];
}
export const CHANGE_LOG_SHEETS = ["Versions", "Changes", "Uploads", "Settings", "About"] as const;

const n = (x: number) => x.toLocaleString("en-US");

/** change_log.xlsx, built in the browser from GET …/changelog (the server recorded the export before it answered):
 *  Versions (every version, newest first, with what it was made from), Changes (each student's section of a course
 *  before and after each version), Uploads (each file of each upload), Settings (room capacities, section maxes, term
 *  settings) and About (what the file is, who made it when, and whether a cap cut it short). Times as stored (ISO, UTC). */
export function changeLogSheets(d: ChangeLogData): Sheet[] {
  const runs = new Map((d.runs ?? []).map((r) => [r.id, r]));
  const words = new Map(d.versions.map((v) => [`${v.runNumber}/${v.id}`, logKindWords(v)]));
  const what = (runNumber: number, versionId: string, kind: VersionKind) => words.get(`${runNumber}/${versionId}`) ?? VERSION_KIND_WORDS[kind] ?? plainWords(kind);
  const datasets = new Set(d.uploads.map((u) => u.datasetId)).size;
  return [
    {
      name: "Versions",
      header: ["run", "version", "what", "who", "when", "why", "made_from", "changed", "added", "removed", "final_amended", "made_by"],
      rows: d.versions.map((v) => [
        v.runNumber,
        v.number,
        logKindWords(v),
        v.actor,
        v.createdAt,
        v.reason,
        parentWords(v, runs, d.versions),
        v.diffCounts?.changed ?? 0,
        v.diffCounts?.added ?? 0,
        v.diffCounts?.removed ?? 0,
        v.amendsFinal ? "yes" : "",
        v.via === "advisor" ? "an advisor" : v.via === "ask" ? "Ask" : "staff",
      ]),
    },
    {
      name: "Changes",
      header: ["run", "version", "what", "who", "when", "andrew_id", "course", "before", "after"],
      rows: d.changes.map((c) => [c.runNumber, c.versionNumber, what(c.runNumber, c.versionId, c.kind), c.actor, c.at, c.student, c.course, c.from, c.to]),
    },
    {
      name: "Uploads",
      header: ["uploaded", "by", "file", "kind", "rows", "sha256", "dataset"],
      rows: d.uploads.map((u) => [u.uploadedAt, u.uploadedBy, u.filename, u.kind, u.rows, u.sha256, u.datasetId]),
    },
    {
      name: "Settings",
      header: ["when", "who", "what", "change", "applies_to"],
      rows: d.settings.map((e) => {
        const w = settingsChange(e);
        return [e.ts, e.actor, w.what, w.change, w.detail];
      }),
    },
    {
      name: "About",
      header: ["item", "value"],
      rows: [
        ["Term", d.term.name],
        ["Data", d.term.dataMode],
        ["Term status", d.term.status],
        ["Made", d.generatedAt],
        ["Made by", d.generatedBy],
        ["Versions", d.versions.length],
        ["Change rows", d.changes.length],
        ["Uploads", `${n(datasets)} (${n(d.uploads.length)} files)`],
        ["Settings changes", d.settings.length],
        [
          "Complete",
          d.truncated
            ? `No: a cap was hit. The file covers the newest ${LOG_RUNS} runs and their newest ${n(CHANGELOG_VERSIONS_MAX)} versions, at most ${n(CHANGELOG_ROWS_MAX)} change rows, ${n(CHANGELOG_DIFFS_MAX)} rebuilt or restored versions compared, ${n(CHANGELOG_UPLOADS_MAX)} uploads and ${n(CHANGELOG_SETTINGS_MAX)} settings changes. History has the rest.`
            : "Yes",
        ],
        [
          "How to read it",
          "Versions lists every version, newest first; made_from is the version it was made from. Changes lists each student's section of a course before and after a version: an edit lists what it changed, and a build, restore, undo or imported sheet is compared with the version it was made from (the term's first build lists none). Uploads lists each file of each upload; Settings the room capacities, section maxes and term settings changed in the app.",
        ],
        ["Student data", "It names students by Andrew ID: keep and share it as you would the schedule itself."],
      ],
    },
  ];
}
