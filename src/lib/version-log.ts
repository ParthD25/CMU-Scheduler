// Server only (round 10, stream V): a term's versions read like `git log --all`, and the change-log workbook's data
// (exportChangeLog, below). GET …/log answers one page of the term's runs and versions, newest first, with each
// version's parent link (the version before it, or for a run's v1 the run's `source`; changelog-workbook.ts
// parentRef). Queries keep the store's rule: one single-field orderBy per subcollection, never a composite index, so
// the runs are fanned out (no collection-group query) and merged here.
//   - Runs: the newest LOG_RUNS of the term (one read each). A term with more says so (`truncated`); their versions
//     are left out of the log (a restore copies an older run into a new one, so the newest runs carry the work).
//   - Versions: each run's own versions, newest first by createdAt, read a few at a time (at most LOG_CHUNK) and only
//     when the merge needs that run's next one (a lazy k-way merge), so a page costs about `limit` reads plus a chunk
//     per busy run, never every version of every run. The first page knows each run's count (versionCounter), so a
//     run is read out without an empty query.
//   - Paging: `nextBefore` is the instant (ms) of the page's last version; the next page reads strictly before it, and
//     a page never ends between two versions of the same millisecond (they all go in).
import { Timestamp, type DocumentSnapshot, type Query } from "firebase-admin/firestore";
import { actorOf } from "./audit-actor";
import { appendAudit } from "./audit-chain";
import {
  CHANGELOG_DIFFS_MAX,
  CHANGELOG_ROWS_MAX,
  CHANGELOG_SETTINGS_MAX,
  CHANGELOG_UPLOADS_MAX,
  CHANGELOG_UPLOADS_SCAN,
  CHANGELOG_VERSIONS_MAX,
  LOG_RUNS,
  parentRef,
  SETTINGS_AUDIT_ACTIONS,
} from "./changelog-workbook";
import { serverIso } from "./clock";
import { adminDb, fromSnap, HttpError, type SignedIn } from "./firebaseAdmin";
import { sha256Hex } from "./hash";
import { diffAssignments, getVersion, VERSION_FIELDS, writeAudit } from "./store";
import type {
  AuditEvent,
  ChangeLogData,
  ChangeLogRow,
  ChangeLogUpload,
  DatasetMeta,
  FileKind,
  Term,
  TermLog,
  TermLogRun,
  TermLogVersion,
  Version,
  VersionChange,
} from "./types";

/** The newest runs a log page covers (changelog-workbook.ts, so the change log's About sheet can say it too). */
export { LOG_RUNS };
/** Versions per page: the default and the most a caller may ask for. */
export const LOG_LIMIT_DEFAULT = 100;
export const LOG_LIMIT_MAX = 200;
/** The most versions read from one run at a time, as the merge needs them (newestAcross starts each run on a fair
 *  share of the page and doubles from there). */
export const LOG_CHUNK = 10;

const RUN_FIELDS = ["number", "kind", "status", "label", "createdBy", "createdAt", "timingMs", "stoppedEarly", "headVersionId", "versionCounter", "source", "finalizedBy", "finalizedAt"] as const;
/** What a log row carries of a version (never its blobs or change rows). */
export const LOG_VERSION_FIELDS = ["number", "parentVersionId", "kind", "actor", "createdAt", "reason", "diffCounts", "via", "revertOf", "amendsFinal", "fromVersionId"] as const;

const runsCol = (termId: string) => adminDb().collection("terms").doc(termId).collection("runs");

/** `?before=&limit=`: an instant (ISO) and a whole number from 1 to LOG_LIMIT_MAX; 400 in plain words otherwise. */
export function parseLogQuery(before: string | null, limit: string | null): { before: Timestamp | null; limit: number } {
  let at: Timestamp | null = null;
  if (before !== null && before !== "") {
    const ms = Date.parse(before);
    if (!Number.isFinite(ms)) throw new HttpError(400, "before must be an instant, like 2026-10-23T18:00:00.000Z.");
    at = Timestamp.fromMillis(ms);
  }
  let n = LOG_LIMIT_DEFAULT;
  if (limit !== null && limit !== "") {
    n = Number(limit);
    if (!/^\d+$/.test(limit) || !Number.isInteger(n) || n < 1 || n > LOG_LIMIT_MAX) throw new HttpError(400, `limit must be a whole number from 1 to ${LOG_LIMIT_MAX}.`);
  }
  return { before: at, limit: n };
}

/** One source of items for the merge, newest first: `read(n)` answers at most n more (fewer only once it is out). */
export interface NewestStream<T> {
  read: (n: number) => Promise<T[]>;
  /** How many items it has left at most (Infinity when unknown); 0 once it is read out. */
  left: () => number;
}

/** The newest `limit` items across `streams` (each newest first), reading a stream only when its next item is needed:
 *  first a fair share of the page (limit ÷ streams, at least 2), then twice as many each time that stream runs dry, up
 *  to `chunk`. So many runs cost little each, a busy run few queries, and a page reads about its own size plus a chunk
 *  per busy run. `cmp` orders newest first; `instant` is an item's time in ms. Once `limit` is reached, items of the
 *  last item's instant still go in (each stream is asked for at most one more to see), so a page that ends there never
 *  splits them. `more`: something older is left. */
export async function newestAcross<T>(
  streams: NewestStream<T>[],
  limit: number,
  chunk: number,
  cmp: (a: T, b: T) => number,
  instant: (t: T) => number,
): Promise<{ items: T[]; more: boolean }> {
  const first = Math.min(chunk, Math.max(2, Math.ceil(limit / Math.max(1, streams.length))));
  const state = streams.map((s) => ({ s, buf: [] as T[], done: s.left() <= 0, next: first }));
  const fill = async (boundary: boolean) =>
    Promise.all(
      state
        .filter((x) => !x.buf.length && !x.done)
        .map(async (x) => {
          const want = Math.min(boundary ? 1 : x.next, x.s.left());
          const got = want > 0 ? await x.s.read(want) : [];
          x.buf.push(...got);
          if (!boundary) x.next = Math.min(chunk, x.next * 2);
          if (got.length < want || x.s.left() <= 0) x.done = true;
        }),
    );
  const items: T[] = [];
  for (;;) {
    await fill(items.length >= limit);
    const live = state.filter((x) => x.buf.length);
    if (!live.length) return { items, more: false };
    const best = live.reduce((a, b) => (cmp(b.buf[0], a.buf[0]) < 0 ? b : a));
    if (items.length >= limit && instant(best.buf[0]) !== instant(items[items.length - 1])) return { items, more: true };
    items.push(best.buf.shift() as T);
  }
}

const ms = (iso: string) => Date.parse(iso);
/** Newest first: by instant, then the newer run, then the newer version. */
export const newestFirst = (a: TermLogVersion, b: TermLogVersion) => ms(b.createdAt) - ms(a.createdAt) || b.runNumber - a.runNumber || b.number - a.number;

function logRun(snap: DocumentSnapshot): TermLogRun {
  const r = fromSnap<TermLogRun & Record<string, unknown>>(snap);
  const out: Record<string, unknown> = { id: r.id };
  for (const k of RUN_FIELDS) out[k] = r[k] ?? null;
  if (out.stoppedEarly === null) delete out.stoppedEarly; // missing before round 10, and on a run that finished
  return out as unknown as TermLogRun;
}

/** One version as a log row: its metadata only, picked field by field (a Firestore `select` already leaves the blobs
 *  behind; this keeps the answer the same where it doesn't). */
export function logVersion(snap: DocumentSnapshot, run: { id: string; number: number }): TermLogVersion {
  const v = fromSnap<Version & Record<string, unknown>>(snap);
  const row: TermLogVersion = {
    id: v.id,
    runId: run.id,
    runNumber: run.number,
    number: v.number,
    parentVersionId: v.parentVersionId ?? null,
    kind: v.kind,
    actor: v.actor,
    createdAt: v.createdAt,
    reason: v.reason ?? "",
    diffCounts: v.diffCounts ?? { changed: 0, added: 0, removed: 0 },
    fromVersionId: v.fromVersionId ?? null,
  };
  if (v.via) row.via = v.via;
  if (v.revertOf) row.revertOf = v.revertOf;
  if (v.amendsFinal === true) row.amendsFinal = true;
  return row;
}

/** One run's versions as a stream, newest first by createdAt (strictly before `before` when set), `fields` each.
 *  The first page knows how many the run has (versionCounter), so a run is read out without an empty query; an older
 *  page reads on until a short answer (how many are older than `before` isn't stored anywhere). */
export function runVersions<T>(termId: string, run: TermLogRun, before: Timestamp | null, fields: readonly string[], map: (snap: DocumentSnapshot) => T): NewestStream<T> {
  let left = before ? Number.POSITIVE_INFINITY : Math.max(0, run.versionCounter);
  let cursor: DocumentSnapshot | null = null;
  const col = runsCol(termId).doc(run.id).collection("versions");
  return {
    left: () => left,
    read: async (n) => {
      let q: Query = (before ? col.where("createdAt", "<", before) : col).orderBy("createdAt", "desc");
      if (cursor) q = q.startAfter(cursor);
      const snap = await q.limit(n).select(...fields).get();
      if (snap.docs.length) cursor = snap.docs[snap.docs.length - 1];
      left = snap.docs.length < n ? 0 : Math.max(0, left - snap.docs.length);
      return snap.docs.map(map);
    },
  };
}

/** The newest LOG_RUNS runs of the term (one read each), newest first. */
export async function newestRuns(termId: string): Promise<TermLogRun[]> {
  const snap = await runsCol(termId).orderBy("number", "desc").limit(LOG_RUNS).select(...RUN_FIELDS).get();
  return snap.docs.map(logRun);
}

/** GET /api/terms/{t}/log (V4; staff, read only): one page of the term's versions across its newest runs. */
export async function readTermLog(term: Pick<Term, "id" | "runCounter">, before: string | null, limit: string | null): Promise<TermLog> {
  const q = parseLogQuery(before, limit);
  const runs = await newestRuns(term.id);
  // a run made at or after `before` has no version before it (its v1 is as old as the run)
  const cutoff = q.before ? q.before.toMillis() : Infinity;
  const streams = runs
    .filter((r) => ms(r.createdAt) < cutoff)
    .map((r) => runVersions(term.id, r, q.before, LOG_VERSION_FIELDS, (s) => logVersion(s, r)));
  const { items, more } = await newestAcross(streams, q.limit, LOG_CHUNK, newestFirst, (v) => ms(v.createdAt));
  const olderRuns = (term.runCounter ?? runs.length) > runs.length;
  return {
    runs,
    versions: items,
    truncated: olderRuns || more,
    nextBefore: more && items.length ? new Date(ms(items[items.length - 1].createdAt)).toISOString() : null,
  };
}

// ---------- the change-log workbook's data (V5) ----------
// The caps (CHANGELOG_*) live in changelog-workbook.ts, so the file's About sheet names the same numbers.
const CHANGELOG_CHUNK = 50;
const DIFFS_AT_ONCE = 5;
export const CHANGE_LOG_FILE = "change_log.xlsx";
/** Versions whose change is their placements as a whole (a build, a restore, an undo, an imported sheet): their rows
 *  are a diff against the parent. Every other kind stores the rows it changed. */
const DIFF_KINDS: ReadonlySet<string> = new Set(["engine", "restore", "undo", "reimport"]);

/** A version's stored change rows as Changes-sheet rows (a swap's dropped course is a row of its own). */
function savedRows(base: Omit<ChangeLogRow, "student" | "course" | "from" | "to">, rows: VersionChange[]): ChangeLogRow[] {
  return rows.flatMap((c) => [
    { ...base, student: c.student, course: c.course, from: c.from ?? null, to: c.to ?? null },
    ...(c.alsoDrop ? [{ ...base, student: c.student, course: c.alsoDrop, from: c.alsoFrom ?? null, to: null }] : []),
  ]);
}

/** One version's Changes-sheet rows: its stored rows, or (DIFF_KINDS) a diff against its parent; the term's first build
 *  has none (the Versions sheet has its counts). `diff` is null once the diff cap is reached. */
async function rowsOf(
  termId: string,
  run: TermLogRun,
  x: { row: TermLogVersion; change: VersionChange | null; changes: VersionChange[] | null },
  diff: boolean,
): Promise<{ rows: ChangeLogRow[]; capped: boolean }> {
  const v = x.row;
  const base = { runNumber: v.runNumber, versionNumber: v.number, versionId: v.id, kind: v.kind, actor: v.actor, at: v.createdAt };
  if (!DIFF_KINDS.has(v.kind)) return { rows: savedRows(base, x.changes?.length ? x.changes : x.change ? [x.change] : []), capped: false };
  const parent = parentRef(run, v);
  if (!parent) return { rows: [], capped: false };
  if (!diff) return { rows: [], capped: true };
  try {
    const [a, b] = await Promise.all([getVersion(termId, parent.runId, parent.versionId), getVersion(termId, run.id, v.id)]);
    return { rows: diffAssignments(a.assignments, b.assignments).changes.map((c) => ({ ...base, student: c.andrewId, course: c.course, from: c.before, to: c.after })), capped: false };
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return { rows: [], capped: false }; // a parent that is gone
    throw err;
  }
}

/** The uploads of the term, newest first (the checked files, never a dataset derived for one build). Round 10
 *  (integration): derived datasets don't count toward the cap. Datasets are read newest first, a page at a time, until
 *  CHANGELOG_UPLOADS_MAX uploads are found or CHANGELOG_UPLOADS_SCAN datasets were read; `capped` only when an upload
 *  may be left out. */
async function uploadsOf(termId: string): Promise<{ uploads: ChangeLogUpload[]; capped: boolean }> {
  const col = adminDb().collection("terms").doc(termId).collection("datasets");
  const found: DocumentSnapshot[] = [];
  let cursor: DocumentSnapshot | null = null;
  let scanned = 0;
  let capped = false;
  for (;;) {
    const want = Math.min(CHANGELOG_UPLOADS_MAX + 1, CHANGELOG_UPLOADS_SCAN + 1 - scanned);
    let q: Query = col.orderBy("uploadedAt", "desc");
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.limit(want).select("inputs", "uploadedBy", "uploadedAt", "derived").get();
    scanned += snap.size;
    for (const d of snap.docs) if (!d.get("derived")) found.push(d);
    if (found.length > CHANGELOG_UPLOADS_MAX) {
      capped = true;
      break;
    }
    if (snap.size < want) break; // read to the end
    if (scanned > CHANGELOG_UPLOADS_SCAN) {
      capped = true; // the scan's cap: older uploads may be there
      break;
    }
    cursor = snap.docs[snap.docs.length - 1];
  }
  const uploads = found.slice(0, CHANGELOG_UPLOADS_MAX).flatMap((d) => {
    const m = fromSnap<DatasetMeta>(d);
    return Object.entries(m.inputs ?? {}).map(([kind, input]) => ({
      datasetId: d.id,
      uploadedBy: m.uploadedBy,
      uploadedAt: m.uploadedAt,
      kind: kind as FileKind,
      filename: input?.filename ?? "",
      rows: input?.rows ?? 0,
      sha256: input?.sha256 ?? "",
    }));
  });
  return { uploads, capped };
}

/** The settings changes stream K writes (K5), newest first: one `in` query over the three kinds, at most
 *  CHANGELOG_SETTINGS_MAX rows in all (round 10, integration: one cap, not one per kind, for the read cost). No
 *  composite index, so past the cap the rows kept are cut by id, not by time, and `truncated` says so. */
async function settingsOf(termId: string): Promise<{ settings: AuditEvent[]; capped: boolean }> {
  const snap = await adminDb()
    .collection("terms")
    .doc(termId)
    .collection("audit")
    .where("action", "in", [...SETTINGS_AUDIT_ACTIONS])
    .limit(CHANGELOG_SETTINGS_MAX + 1)
    .get();
  const settings = snap.docs.slice(0, CHANGELOG_SETTINGS_MAX).map((d) => fromSnap<AuditEvent>(d)).sort((a, b) => b.ts.localeCompare(a.ts));
  return { settings, capped: snap.size > CHANGELOG_SETTINGS_MAX };
}

/**
 * GET /api/terms/{t}/changelog (V5; Allow download/export): what the browser builds change_log.xlsx from. Reads the
 * newest 30 runs, their newest 300 versions with their change rows (no placements), the placements of at most 100
 * versions whose change is a whole new state (a build, restore, undo or imported sheet: diffed against their parent),
 * the uploads and the settings changes (CHANGELOG_READS_MAX adds up the worst case). Then, before anything is
 * answered, ONE chain entry (data.export, the counts only) and, the first time this person takes it at this head, the
 * term's export row (History says who took it), in one transaction: no entry, no data (the chain's 503). A cap hit
 * says `truncated`.
 */
export async function exportChangeLog(user: SignedIn, term: Term): Promise<ChangeLogData> {
  const runs = await newestRuns(term.id);
  const runById = new Map(runs.map((r) => [r.id, r]));
  const streams = runs.map((r) =>
    runVersions(term.id, r, null, VERSION_FIELDS, (s) => ({
      row: logVersion(s, r),
      change: (s.get("change") as VersionChange | null | undefined) ?? null,
      changes: (s.get("changes") as VersionChange[] | null | undefined) ?? null,
    })),
  );
  const picked = await newestAcross(streams, CHANGELOG_VERSIONS_MAX, CHANGELOG_CHUNK, (a, b) => newestFirst(a.row, b.row), (x) => ms(x.row.createdAt));
  let truncated = picked.more || (term.runCounter ?? runs.length) > runs.length;

  // the Changes sheet, newest version first; the diffs a few at a time, the cap counted in version order
  const parts: ChangeLogRow[][] = picked.items.map(() => []);
  let diffs = 0;
  const jobs = picked.items.map((x, i) => {
    const run = runById.get(x.row.runId) as TermLogRun;
    const diff = DIFF_KINDS.has(x.row.kind) && !!parentRef(run, x.row) && diffs++ < CHANGELOG_DIFFS_MAX;
    return { i, run, x, diff };
  });
  let rows = 0;
  for (let at = 0; at < jobs.length; at += DIFFS_AT_ONCE) {
    const done = await Promise.all(jobs.slice(at, at + DIFFS_AT_ONCE).map((j) => rowsOf(term.id, j.run, j.x, j.diff)));
    done.forEach((d, k) => {
      parts[at + k] = d.rows;
      rows += d.rows.length;
      if (d.capped) truncated = true;
    });
    if (rows >= CHANGELOG_ROWS_MAX) {
      // the older versions' rows are left out (their Versions rows stay)
      if (at + DIFFS_AT_ONCE < jobs.length || rows > CHANGELOG_ROWS_MAX) truncated = true;
      break;
    }
  }
  const changes = parts.flat().slice(0, CHANGELOG_ROWS_MAX);

  const [{ uploads, capped: uploadsCapped }, { settings, capped: settingsCapped }] = await Promise.all([uploadsOf(term.id), settingsOf(term.id)]);
  truncated ||= uploadsCapped || settingsCapped;
  const versions = picked.items.map((x) => x.row);

  // the record, before the answer: the chain entry every time, the term's export row once per person and head
  const headRunId = term.headRunId ?? null;
  // round 10 (integration): a head run older than the newest 30 is read for its head (1 read), so the row keeps it
  let headVersionId = (headRunId && runById.get(headRunId)?.headVersionId) || null;
  if (headRunId && !runById.has(headRunId)) {
    const h = await runsCol(term.id).doc(headRunId).get();
    headVersionId = h.exists ? ((h.get("headVersionId") as string | null | undefined) ?? null) : null;
  }
  const ref = adminDb()
    .collection("terms")
    .doc(term.id)
    .collection("audit_client")
    .doc(sha256Hex([user.email, "export", headRunId ?? "", headVersionId ?? "", CHANGE_LOG_FILE].join("\n")).slice(0, 32));
  await adminDb().runTransaction(async (tx) => {
    const seen = (await tx.get(ref)).exists;
    await appendAudit(tx, actorOf(user), {
      type: "data.export",
      target: { termId: term.id, file: CHANGE_LOG_FILE },
      details: { source: "change_log", versions: versions.length, changes: changes.length, uploads: uploads.length, settings: settings.length, truncated },
    });
    if (!seen) writeAudit(tx, term.id, user, "export", { runId: headRunId, versionId: headVersionId, meta: { file: CHANGE_LOG_FILE, scope: "term" } }, ref);
  });
  return {
    term: { id: term.id, name: term.name, status: term.status, dataMode: term.dataMode },
    generatedAt: serverIso(),
    generatedBy: user.email,
    runs,
    versions,
    changes,
    uploads,
    settings,
    truncated,
  };
}
