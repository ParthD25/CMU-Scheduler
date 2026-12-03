// Server only. Files archive: Firestore metadata + Firebase Storage, with Firestore chunks when Storage is missing.
import { FieldValue, Timestamp, type CollectionReference, type DocumentData, type DocumentReference, type Transaction } from "firebase-admin/firestore";
import { actorOf } from "./audit-actor";
import { appendAudit, ChainError } from "./audit-chain";
import { serverNow } from "./clock";
import { logFailure } from "./failure-log";
import { adminApp, adminDb, checkId, fromSnap, HttpError, isContentionError, isQuotaError, plain, type User } from "./firebaseAdmin";
import { decodeBlobParts, encodeBlobParts } from "./archive-chunks";
import { FILING_UNFINISHED_REASON, gapLabel } from "./filing-notice";
import { canonicalJson, sha256Hex } from "./hash";
import { cutWhole } from "./choices";
import {
  ALL_PROGRAMS,
  ARCHIVE_NAME_MAX,
  archivedFolderName,
  archiveSizeError,
  fileVersion,
  isAllowedArchiveName,
  isDeletedTermsFolder,
  safePart,
  zipPart,
  type RunOutput,
} from "./archive-naming";
import type { ArchiveFailure, ArchiveFile, ArchivePending, TermGapsDismissed } from "./types";

export {
  ALL_PROGRAMS,
  ARCHIVE_MAX_BYTES,
  ARCHIVE_ACCEPT,
  DELETED_TERMS,
  SHARED_INPUTS,
  archiveFilename,
  archiveSizeError,
  folderForExport,
  folderForSchoolInput,
  isAllowedArchiveName,
  archivedFolderName,
  markLatest,
  suggestArchiveFolder,
} from "./archive-naming";

const BLOBS = "archive_blobs";
const FILES = "archives";
const LOG = "archive_log";
const FAILURES = "archive_failures";
/** 2026-11-05 (Set B QA): one doc per run output the browser still has to file (expectRunFilings), deleted as each is
 *  filed or reported; one left past FILING_DEADLINE_MS is a gap the Files page shows ("the filing did not finish"). */
const PENDING = "archive_pending";

/** How long a run's filing may take before an output still pending is shown as a gap: the browser's own bound
 *  (auto-archive.ts FILING_LIMIT_MS, 5 minutes) plus the engine's time limit on its last file and some slack. */
export const FILING_DEADLINE_MS = 10 * 60_000;

function filesCol() {
  return adminDb().collection(FILES);
}

function pendingCol() {
  return adminDb().collection(PENDING);
}

export function archiveRef(id: string) {
  return filesCol().doc(checkId(id, "file id"));
}

async function putFirestoreChunks(id: string, bytes: Buffer, contentType: string): Promise<void> {
  const encoded = encodeBlobParts(bytes, contentType);
  const ref = adminDb().collection(BLOBS).doc(id);
  const batch = adminDb().batch();
  batch.set(ref, encoded.meta);
  for (const part of encoded.parts) {
    batch.set(ref.collection("parts").doc(String(part.n)), part);
  }
  await batch.commit();
}

/** Spark has no Storage bucket: after one failed attempt this instance goes straight to Firestore chunks for an hour
 *  instead of paying a failing Storage call per filed document (~30 per build). */
let storageUnavailableUntil = 0;

async function putBytes(id: string, path: string, bytes: Buffer, contentType: string): Promise<"storage" | "firestore"> {
  if (storageUnavailableUntil < Date.now()) {
    try {
      const { getStorage } = await import("firebase-admin/storage");
      const bucketName = process.env.FIREBASE_STORAGE_BUCKET || undefined;
      const bucket = getStorage(adminApp()).bucket(bucketName);
      await bucket.file(path).save(bytes, { contentType, resumable: false, public: false });
      return "storage";
    } catch {
      storageUnavailableUntil = Date.now() + 60 * 60 * 1000;
    }
  }
  // Spark / no bucket: keep the file in Firestore, split across <1 MiB docs.
  await putFirestoreChunks(id, bytes, contentType);
  return "firestore";
}

const INPUT_HASH_RE = /^[0-9a-f]{64}$/;

/** 2026-11-05 (Set B QA, "Some files were not stored under Files"): a filing that failed for a reason that passes
 *  (the chain head busy past the retries, the daily quota, the activity log's own refusals) is answered with that
 *  reason and its status, never recorded as a gap: the browser tries again (auto-archive.ts withFilingRetry), and
 *  recording the gap would append to the same chain and fail the same way. A request that is wrong (a name, a size,
 *  a term the caller cannot edit: HttpError) is the gap that is recorded. */
export function isTransientFilingError(err: unknown): boolean {
  return err instanceof ChainError || isContentionError(err) || isQuotaError(err);
}

/** A document already filed in this term from the same inputs: a run output (dataset, assignments, settings, run
 *  status, file, program, version: archiveInputKey) or an uploaded workbook or table file (its bytes)? Round 2 audit
 *  (2026-10-31): the poster chooses `inputHash`, so it alone never decides identity: the copy on record must also hold
 *  the same bytes (`sha256`, which the server computes), and a server-made advisor workbook is never a match (a post
 *  that names its hash first could otherwise answer for it, and the real filing was dropped as "unchanged"). */
async function findByInputHash(workspaceId: string, inputHash: string, termId: string, sha256: string): Promise<ArchiveFile | null> {
  // the same term only: a term re-created with the same name and inputs files its own copies
  const snaps = await filesCol().where("workspaceId", "==", workspaceId).where("termId", "==", termId).where("inputHash", "==", inputHash).limit(3).get();
  const live = snaps.docs.map((d) => fromSnap<ArchiveFile>(d)).find((f) => !f.deleted && !f.generated && f.sha256 === sha256);
  return live ?? null;
}

async function readBytes(row: ArchiveFile): Promise<Buffer> {
  if (row.backend === "firestore") {
    const ref = adminDb().collection(BLOBS).doc(row.id);
    const snap = await ref.get();
    if (!snap.exists) throw new HttpError(404, "File not found.");
    const meta = snap.data() ?? {};
    let parts: { n: number; data: string }[] = [];
    const chunkCount = Number(meta.chunkCount) || 0;
    if (chunkCount > 0) {
      const docs = await Promise.all(
        Array.from({ length: chunkCount }, (_, i) => ref.collection("parts").doc(String(i)).get()),
      );
      parts = docs.map((d, n) => ({ n, data: typeof d.get("data") === "string" ? d.get("data") : "" }));
    }
    try {
      return Buffer.from(decodeBlobParts(meta, parts));
    } catch {
      throw new HttpError(404, "File not found.");
    }
  }
  const { getStorage } = await import("firebase-admin/storage");
  const bucketName = process.env.FIREBASE_STORAGE_BUCKET || undefined;
  const [buf] = await getStorage(adminApp()).bucket(bucketName).file(row.storagePath).download();
  return buf;
}

async function deleteBytes(row: ArchiveFile): Promise<void> {
  if (row.backend === "firestore") {
    const ref = adminDb().collection(BLOBS).doc(row.id);
    const parts = await ref.collection("parts").listDocuments().catch(() => []);
    const batch = adminDb().batch();
    for (const p of parts) batch.delete(p);
    batch.delete(ref);
    await batch.commit().catch(() => undefined);
    return;
  }
  try {
    const { getStorage } = await import("firebase-admin/storage");
    const bucketName = process.env.FIREBASE_STORAGE_BUCKET || undefined;
    await getStorage(adminApp()).bucket(bucketName).file(row.storagePath).delete({ ignoreNotFound: true });
  } catch {
    /* bucket missing */
  }
}

function newId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** Every live file of the workspace, or with `termId` only that term's (one more equality filter: the single-field
 *  indexes are merged, no composite index). */
export async function listArchiveFiles(workspaceId: string, termId?: string): Promise<ArchiveFile[]> {
  let q = filesCol().where("workspaceId", "==", workspaceId);
  if (termId) q = q.where("termId", "==", termId);
  const snaps = await q.get();
  return snaps.docs
    .map((d) => fromSnap<ArchiveFile>(d))
    .filter((f) => !f.deleted)
    .sort((a, b) => (a.year !== b.year ? b.year - a.year : b.createdAt.localeCompare(a.createdAt)));
}

interface ArchiveSlot {
  workspaceId: string;
  termId: string;
  program: string;
  kind: string;
}
const slotQuery = (s: ArchiveSlot) =>
  filesCol().where("workspaceId", "==", s.workspaceId).where("termId", "==", s.termId).where("program", "==", s.program).where("kind", "==", s.kind);
const newestLive = (files: ArchiveFile[]) => files.filter((f) => !f.deleted).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
const filesOf = (snaps: FirebaseFirestore.QuerySnapshot) => snaps.docs.map((d) => fromSnap<ArchiveFile>(d));

/** The advisor workbooks: the only kind an advisor is ever served; the capture is the program the workbook is for. */
const ADVISOR_KIND = /^advisor_(.+)\.xlsx$/;
export const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** Round 2 audit (2026-10-31): what the server made the workbook from, written once by the server when it files a
 *  workbook it generated itself (advisor-workbooks.ts) and never by POST /api/files, whatever that body says. */
export const ADVISOR_GENERATOR = "server-export-1";
export type AdvisorProvenance = NonNullable<ArchiveFile["generated"]>;
/** The run a copy is checked against: the advisor's run as stored (programs [] = all). `status`/`practice` are what
 *  the engine stamps on the cover ("DRAFT · Run #1 v1"), `number` orders the term's runs (the ?older=1 look-up). */
export type AdvisorRun = { id: string; headVersionId: string; programs?: unknown; status?: unknown; practice?: unknown; number?: unknown };

/** Whether a filed copy may be served to an advisor as `run`'s workbook: the one predicate every look-up uses. Only a
 *  copy the server generated (`generated`, which no client can set) whose provenance agrees with the doc itself, for a
 *  program its kind names and the run covers. why (round 2 audit): labels a client posts (source, run, version,
 *  program, kind) say nothing about the bytes, so they never make a copy advisor-visible; a copy with no provenance,
 *  provenance that disagrees, or no run to check it against is a no (fail closed). */
export function advisorCopyOk(f: Pick<ArchiveFile, "workspaceId" | "termId" | "runId" | "versionId" | "kind" | "deleted" | "generated" | "sha256">, run: AdvisorRun | null): boolean {
  const g = f.generated;
  if (!g || typeof g !== "object" || f.deleted || !run) return false;
  const program = ADVISOR_KIND.exec(f.kind)?.[1];
  return (
    g.generator === ADVISOR_GENERATOR &&
    !!program &&
    g.program === program &&
    g.kind === f.kind &&
    g.workspaceId === f.workspaceId &&
    g.termId === f.termId &&
    g.runId === f.runId &&
    g.runId === run.id &&
    !!g.versionId &&
    g.versionId === f.versionId &&
    // round 2 review (2026-10-31): the run's status and practice flag are stamped on the cover and in the name, so a copy
    // made while the run was a draft is no copy of the FINAL run (Mark final regenerates it) and the FINAL one is no
    // copy once Undo final makes the run a draft again (the draft copy filed before is served again)
    typeof g.runStatus === "string" &&
    g.runStatus === run.status &&
    g.practice === !!run.practice &&
    typeof g.sha256 === "string" &&
    INPUT_HASH_RE.test(g.sha256) &&
    g.sha256 === f.sha256 &&
    (!Array.isArray(run.programs) || run.programs.length === 0 || run.programs.includes(program))
  );
}

/** One run doc of a term for the check (null when there is none). A failed read throws: the caller answers an error,
 *  never a copy it could not check (round 2 audit: it used to fall back to the labels). */
async function readAdvisorRun(termId: string, runId: string): Promise<AdvisorRun | null> {
  const ref = adminDb().collection("terms").doc(checkId(termId, "term id")).collection("runs").doc(checkId(runId, "run id"));
  const snap = await ref.get().catch(() => {
    throw new HttpError(503, "The workbook could not be checked against its schedule just now. Try again in a moment.");
  });
  if (!snap.exists) return null;
  return { id: snap.id, headVersionId: String(snap.get("headVersionId") ?? ""), programs: snap.get("programs"), status: snap.get("status"), practice: snap.get("practice"), number: snap.get("number") };
}

/** The advisor's workbook of one program in a term: the newest live copy the server generated for `runId` (the run
 *  the advisor sees, advisorRunId), checked with advisorCopyOk against that run (`run` when the caller already read
 *  it, else one read). One query on the slot and the run (equality filters only, no composite index). Round 2 audit
 *  (2026-10-31): no other run's copy stands in for it any more (a draft term's advisor was shown an older run's
 *  workbook as current), and nothing is flagged on the way (a copy refused at filing was promoted on read). With
 *  `older`, and only then, the newest checked copy of a run numbered before the advisor's, marked `older: true`, for
 *  an advisor who asked for it by name (never a newer run: on a FINAL term that is the unpublished draft). Non-advisor kinds have no advisor copy: null. */
export async function latestTermArchiveFile(
  workspaceId: string,
  termId: string,
  program: string,
  kind: string,
  runId?: string | null,
  opts: { run?: AdvisorRun | null; older?: boolean } = {},
): Promise<(ArchiveFile & { older?: true }) | null> {
  if (!ADVISOR_KIND.test(kind) || ADVISOR_KIND.exec(kind)?.[1] !== program) return null;
  const q = slotQuery({ workspaceId, termId, program, kind });
  if (!runId) return null;
  const run = opts.run && opts.run.id === runId ? opts.run : await readAdvisorRun(termId, runId);
  const current = newestLive(filesOf(await q.where("runId", "==", runId).where("deleted", "==", false).get()).filter((f) => advisorCopyOk(f, run)));
  if (current || !opts.older) return current;
  // asked for by name: an OLDER run's copy (numbered before the advisor's run), newest first, each checked against its
  // own run (one read per run tried). Round 2 review (2026-10-31): any other run was taken, so on a FINAL term the
  // draft started from FINAL (numbered after it, never published) was served labelled OLDER
  const before = typeof run?.number === "number" ? run.number : null;
  if (before === null) return null;
  const others = filesOf(await q.where("deleted", "==", false).get())
    .filter((f) => f.runId && f.runId !== runId && f.generated && typeof f.generated.runNumber === "number" && f.generated.runNumber < before)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const f of others.slice(0, 5)) {
    const own = await readAdvisorRun(termId, f.runId);
    if (own && typeof own.number === "number" && own.number < before && advisorCopyOk(f, own)) return { ...f, older: true };
  }
  return null;
}

/** The bytes of an advisor's workbook, re-checked against what the server wrote when it generated them (sha256). A
 *  copy whose bytes no longer match, or that has no provenance, is not served (round 2 audit: verified on every
 *  retrieval, not only when it was chosen). */
export async function readAdvisorWorkbook(workspaceId: string, id: string): Promise<{ file: ArchiveFile; bytes: Buffer }> {
  const { file, bytes } = await readArchiveBytes(workspaceId, id);
  const g = file.generated;
  if (!g || g.workspaceId !== workspaceId || g.sha256 !== file.sha256 || sha256Hex(bytes) !== g.sha256) {
    throw new HttpError(404, "This workbook could not be checked against the schedule it was made from. Ask the program office to build or export it again.");
  }
  return { file, bytes };
}

/** A generated copy already on record for this run, version, program and kind, made while the run had its current
 *  status (advisorCopyOk; round 2 review: Mark final on the same version files a FINAL copy) (the server's own key, never a hash a
 *  client sent): Build or Export pressed again on the same version files nothing new and costs no engine call. */
export async function findGeneratedCopy(workspaceId: string, termId: string, run: AdvisorRun, versionId: string, program: string, kind: string, seatsKey = ""): Promise<ArchiveFile | null> {
  const hits = filesOf(await slotQuery({ workspaceId, termId, program, kind }).where("runId", "==", run.id).where("deleted", "==", false).get());
  // PR 4a.1: made with the same room seats too (a copy from before a room was lowered shows it as fine)
  return newestLive(hits.filter((f) => f.versionId === versionId && advisorCopyOk(f, run) && (f.generated?.seatsKey ?? "") === seatsKey));
}

export async function createArchiveFile(
  user: User,
  body: {
    year: number;
    program: string;
    filename: string;
    contentType?: string;
    data: string;
    source: ArchiveFile["source"];
    termId?: string;
    runId?: string;
    kind?: string;
    workspaceId: string;
    /** sha256 of the export inputs (a run output) or of the uploaded bytes (a school workbook or table file): the same
     *  inputs are never filed twice in one term. */
    inputHash?: string;
    /** Round 10 (F5): the version of `runId` the file was made from, and its number ("Run #3 v5" in the stamp). */
    versionId?: string;
    versionNumber?: number;
    /** 2026-11-05: a run output made while the run was FINAL (the filed name says FINAL-): the pending record it
     *  clears is the FINAL batch's (expectRunFilings), never a draft copy standing in for a FINAL one. */
    final?: boolean;
  },
  /** Round 2 audit (2026-10-31): server code only (advisor-workbooks.ts), never the POST body: the provenance of a
   *  workbook the server generated itself, the one kind of copy an advisor is served (advisorCopyOk). */
  generated?: Omit<AdvisorProvenance, "sha256">,
): Promise<ArchiveFile & { unchanged?: boolean }> {
  const year = Number(body.year);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new HttpError(400, "Choose a year.");
  // 2026-11-03 (SEC-001, Codex review): the program and file name are kept as given, because they are the file's
  // identity (advisor grants, latestTermArchiveFile and findGeneratedCopy look a program up as written, "BS/MS");
  // every place a name becomes a path cleans it instead: storagePath (safePart), zipPath (zipPart) and the download
  // header (attachmentHeader)
  // round 9 (review of round 8): each cut before a character (choices.ts cutWhole); a cut by UTF-16 unit kept half of
  // an emoji, stored as U+FFFD and answered with the lone half
  const program = cutWhole(String(body.program || "").trim(), 40) || ALL_PROGRAMS;
  const filename = cutWhole(String(body.filename || "").trim(), ARCHIVE_NAME_MAX);
  if (!filename || !isAllowedArchiveName(filename)) {
    throw new HttpError(400, "Use an Excel, CSV, or PDF file.");
  }
  let bytes: Buffer;
  try {
    bytes = Buffer.from(body.data, "base64");
  } catch {
    throw new HttpError(400, "The file could not be read.");
  }
  const sizeErr = archiveSizeError(bytes.length, filename);
  if (sizeErr) throw new HttpError(413, sizeErr);
  // the server's own digest of what is stored (round 2 audit): what dedupe and an advisor download check against
  const sha256 = sha256Hex(bytes);
  const inputHash = generated ? "" : body.inputHash && INPUT_HASH_RE.test(body.inputHash) ? body.inputHash : "";
  const { versionId, versionNumber } = fileVersion(body);
  // 2026-11-05: the "filing pending" record this run output clears (expectRunFilings), by its key; null for anything
  // that is not a run's output. PR #131 review (Codex): a download from Export (source export) stores the same output
  // of the same run, so it answers the record too (the tab closed mid-filing, then the missing file was downloaded:
  // Files kept saying it was not filed); the key's draft/FINAL batch comes from the body's `final` as for a run filing
  const pending = (body.source === "run" || body.source === "export") && body.termId && body.runId && body.kind ? pendingRef({ workspaceId: body.workspaceId, termId: body.termId, runId: body.runId, kind: body.kind, program, final: body.final === true }) : null;
  // auto-filed documents only (a run's outputs, the uploaded school workbooks and table files, and since the PR #131
  // review a downloaded export, so a retried filing never makes a second copy): a person's own "Add a file" is filed
  // every time it is asked for
  if (inputHash && (body.source === "run" || body.source === "upload" || body.source === "export")) {
    const same = await findByInputHash(body.workspaceId, inputHash, body.termId || "", sha256);
    // the same bytes filed again (the same version re-filed, or Convert pressed again on the same files)
    if (same) {
      // 2026-11-05: a gap recorded for this file while its first filing was in fact landing (the browser's time
      // limit passed, then it reported the file as not filed) is cleared here too, or the red notice never went
      await clearMatchingArchiveFailures({ workspaceId: body.workspaceId, source: body.source, termId: body.termId || "", kind: body.kind || "", program, filename });
      // the copy on record is this output: nothing pending for it (clearPendingFiling's rule: a read, then the delete
      // only when there is a record, so a retry of the same bytes writes nothing)
      if (pending) await clearPendingFiling({ workspaceId: body.workspaceId, termId: body.termId!, runId: body.runId!, kind: body.kind!, program, final: body.final === true });
      return { ...same, unchanged: true }; // one read instead of a chunked write + log
    }
  }
  const id = newId();
  const storagePath = `archives/${safePart(body.workspaceId, "ws")}/${year}/${safePart(program)}/${id}/${safePart(filename)}`;
  const contentType = generated ? XLSX_TYPE : body.contentType || "application/octet-stream";
  const backend = await putBytes(id, storagePath, bytes, contentType);
  const now = FieldValue.serverTimestamp();
  const doc = {
    year,
    program,
    filename,
    contentType,
    size: bytes.length,
    source: body.source,
    kind: body.kind || "",
    termId: body.termId || "",
    runId: body.runId || "",
    // round 10 (F5): the version the file was made from (null for an upload, a person's own file, or an older client)
    versionId,
    versionNumber,
    workspaceId: body.workspaceId,
    storagePath,
    backend,
    latest: false,
    deleted: false,
    termStatus: "open",
    createdBy: user.email,
    createdAt: now,
    inputHash,
    sha256,
    // round 2 audit: written here once and never updated (the term's folder moves change `program`, not this)
    generated: generated ? { ...generated, sha256 } : null,
  };
  // one transaction (was a batch): the chain's entry for the filed document, its metadata doc and the archive log,
  // or none of them (the bytes went in first; a file exists only once its doc does, so a failed commit leaves no
  // file, and the chunks are dropped again)
  try {
    await adminDb().runTransaction(async (tx) => {
      await appendAudit(tx, actorOf(user), {
        type: "workspace.file_filed",
        target: { workspaceId: body.workspaceId, ...(doc.termId ? { termId: doc.termId } : {}), ...(doc.runId ? { runId: doc.runId } : {}), ...(versionId ? { versionId } : {}), program, file: filename },
        details: { fileId: id, year, source: body.source, kind: doc.kind, size: bytes.length, contentType: doc.contentType, backend, inputHash: inputHash || null, sha256, generated: generated ? generated.generator : null, ...(versionNumber ? { versionNumber } : {}) },
      });
      tx.set(filesCol().doc(id), doc);
      tx.set(adminDb().collection(LOG).doc(), {
        ts: now,
        actor: user.email,
        action: "upload",
        fileId: id,
        filename,
        year,
        program,
        source: body.source,
      });
      // 2026-11-05: the output is on record exactly when its "filing pending" record goes (one transaction), so a
      // reload or a closed tab in between can neither lose the file nor leave a false gap
      if (pending) tx.delete(pending);
    });
  } catch (err) {
    await deleteBytes({ ...asArchiveFile({ ...doc, id }), backend }).catch(() => undefined);
    throw err;
  }
  await clearMatchingArchiveFailures({
    workspaceId: body.workspaceId,
    source: body.source,
    termId: body.termId || "",
    kind: body.kind || "",
    program,
    filename,
  });
  // No re-read of the doc just written (the server timestamp is "now" to the second for the caller's purposes).
  return { id, ...(plain({ ...doc, createdAt: new Date().toISOString() }) as object) } as ArchiveFile;
}

export async function recordArchiveFailure(
  user: User,
  body: {
    year: number;
    program: string;
    filename: string;
    source: ArchiveFile["source"];
    termId?: string;
    runId?: string;
    kind?: string;
    workspaceId: string;
    reason: string;
    /** PR #131 review (Codex): the batch of "filing pending" records this gap answers for, as `final` on a filing
     *  (true: the FINAL batch's record; false: the draft batch's). Left out, both: a report from a tab opened before
     *  the field existed, the only caller that cannot say. */
    final?: boolean;
  },
): Promise<ArchiveFailure> {
  const id = newId();
  const now = FieldValue.serverTimestamp();
  const doc = {
    year: Number(body.year) || 0,
    program: cutWhole(String(body.program || "").trim(), 40) || ALL_PROGRAMS, // round 9: whole characters
    filename: cutWhole(String(body.filename || "").trim(), ARCHIVE_NAME_MAX),
    source: body.source,
    kind: body.kind || "",
    termId: body.termId || "",
    runId: body.runId || "",
    workspaceId: body.workspaceId,
    reason: cutWhole(String(body.reason || "Could not file this document."), 300),
    createdBy: user.email,
    createdAt: now,
  };
  // 2026-11-05: the "filing pending" records this gap answers for (a run output, by term, run, kind and folder): the
  // gap is the record of that output now. One query for both branches below (PR #131 review), run inside the
  // transaction or, at the activity cap, on its own. PR #131 review (Codex): the batch too, when the report names it:
  // Mark final while the draft batch was still filing replaces the draft records with the FINAL batch's (store.patchRun
  // expectRunFilings), so a draft filing's failure is no word on the FINAL copy; before, it took the FINAL record as
  // well, and a late draft success then cleared the gap (clearMatchingArchiveFailures): the FINAL document missing with
  // neither a record nor a notice.
  const byOutput = doc.source === "run" && doc.termId && doc.runId && doc.kind ? pendingCol().where("workspaceId", "==", doc.workspaceId).where("termId", "==", doc.termId).where("runId", "==", doc.runId).where("kind", "==", doc.kind).where("program", "==", doc.program) : null;
  const pendingQuery = byOutput && typeof body.final === "boolean" ? byOutput.where("final", "==", body.final) : byOutput;
  const pendingRefs = async (get: (q: NonNullable<typeof pendingQuery>) => Promise<{ docs: { ref: DocumentReference }[] }>) =>
    pendingQuery ? (await get(pendingQuery)).docs.map((d) => d.ref) : [];
  const event = {
    type: "workspace.file_failed" as const,
    target: { workspaceId: body.workspaceId, ...(doc.termId ? { termId: doc.termId } : {}), ...(doc.runId ? { runId: doc.runId } : {}), program: doc.program, file: doc.filename },
    details: { failureId: id, year: doc.year, source: doc.source, kind: doc.kind, reason: doc.reason },
  };
  try {
    // the gap is a record of its own (the Files page shows it): its chain entry and the doc, or neither
    await adminDb().runTransaction(async (tx) => {
      const pending = await pendingRefs((q) => tx.get(q));
      await appendAudit(tx, actorOf(user), event);
      tx.set(adminDb().collection(FAILURES).doc(id), doc);
      for (const ref of pending) tx.delete(ref);
    });
  } catch (err) {
    // 2026-11-05 (Set B QA): at the day's activity limit the chain refuses every entry (429), the filing itself
    // included; writing the gap down must not need the chain then, or the file goes missing with nothing on record
    // (the first pass's finding 5). The gap doc is a note of what is NOT on record, not a change to it, so it is
    // written alone, marked `unlogged`, and the Files page shows it like any other; the day's limit is the reason the
    // doc carries. Every other failure (the chain busy, the quota, a missing key) still passes through: the browser
    // tries again (503) or the owner has a setting to fix.
    if (!(err instanceof ChainError && err.status === 429)) throw err;
    const batch = adminDb().batch();
    batch.set(adminDb().collection(FAILURES).doc(id), { ...doc, unlogged: true });
    for (const ref of await pendingRefs((q) => q.limit(50).get())) batch.delete(ref);
    await batch.commit();
  }
  // 2026-11-09: the owner's Logs note that a gap happened, by who, in which term; the gap itself (its file and reason)
  // stays on Files, the one place it is listed and dismissed
  logFailure("files", { code: "filing_gap", message: "A document couldn't be filed under Files; the gap is listed there.", user, termId: doc.termId || null, workspaceId: body.workspaceId });
  const snap = await adminDb().collection(FAILURES).doc(id).get();
  return fromSnap<ArchiveFailure>(snap);
}

export async function listArchiveFailures(workspaceId: string): Promise<ArchiveFailure[]> {
  const snaps = await adminDb().collection(FAILURES).where("workspaceId", "==", workspaceId).get();
  return snaps.docs
    .map((d) => fromSnap<ArchiveFailure>(d))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 100);
}

// ---------- 2026-11-05 (Set B QA): every run output is filed or has a gap on record ----------
// The browser files a run's outputs in the background for up to five minutes (auto-archive.ts archiveRunOutputs); a
// reload or a closed tab in the middle used to leave the rest unfiled AND unreported (the first pass's finding 4).
// Now the server knows what to expect: when a run is created (store.createRun) or marked final (store.patchRun), one
// doc per expected output goes into archive_pending; the filing of that output deletes it in the same transaction
// (createArchiveFile), a gap reported for it replaces it (recordArchiveFailure), and whatever is still there past
// FILING_DEADLINE_MS shows under Files and on Build/Results as a gap with "File this run's outputs now".

/** The key of one expected output: the run, the file and its folder, and whether it is the FINAL batch's. */
export interface PendingKey {
  workspaceId: string;
  termId: string;
  runId: string;
  kind: string;
  program: string;
  final: boolean;
}

/** The doc id of a pending record: the hash of its key (a program name may hold "/", which no doc id can), so the
 *  filing that answers it needs no query: one delete by id inside its own transaction. */
export const pendingId = (key: PendingKey): string =>
  sha256Hex(canonicalJson({ ws: key.workspaceId, t: key.termId, r: key.runId, k: key.kind, p: key.program, f: key.final })).slice(0, 40);

const pendingRef = (key: PendingKey) => pendingCol().doc(pendingId(key));

/** The pending record of an output already on record (a filing answered "unchanged": createArchiveFile's dedupe, or a
 *  generated advisor copy findGeneratedCopy found) goes: nothing is missing. Best effort: one read, and the delete only
 *  when there is a record (the usual case, a re-filing of the same bytes with nothing pending, then writes nothing; a
 *  blind delete counted as a write). */
export async function clearPendingFiling(key: PendingKey): Promise<void> {
  const ref = pendingRef({ ...key, program: cutWhole(key.program.trim(), 40) || ALL_PROGRAMS }); // as the filing names it
  try {
    if ((await ref.get()).exists) await ref.delete();
  } catch {
    /* best effort: the record shows as a gap after its deadline at worst, with File-now */
  }
}

/** Inside the transaction that creates or finalizes a run, after its reads: one "filing pending" doc per expected
 *  output (archive-naming.ts expectedRunOutputs). The program is normalized as createArchiveFile stores it, so the
 *  filing's key matches. */
export function expectRunFilings(
  tx: Pick<Transaction, "set">,
  opts: { workspaceId: string; termId: string; runId: string; versionId: string; year: number; final: boolean; outputs: readonly RunOutput[]; createdBy: string; now: Timestamp },
): number {
  for (const o of opts.outputs) {
    const program = cutWhole(o.program.trim(), 40) || ALL_PROGRAMS; // round 9: whole characters, as the filing names it
    const key: PendingKey = { workspaceId: opts.workspaceId, termId: opts.termId, runId: opts.runId, kind: o.kind, program, final: opts.final };
    tx.set(pendingRef(key), {
      workspaceId: opts.workspaceId,
      termId: opts.termId,
      runId: opts.runId,
      versionId: opts.versionId,
      year: opts.year,
      kind: o.kind,
      program,
      final: opts.final,
      source: "run",
      createdBy: opts.createdBy,
      createdAt: opts.now,
    });
  }
  return opts.outputs.length;
}

/** Inside a transaction, with its other reads (Firestore wants every read before any write, the chain's head read in
 *  appendAudit included): the pending records of one run, for the caller to delete after the chain append (Mark final
 *  replaces the draft batch with the FINAL one; Undo final expects nothing of a draft again). */
export async function readRunFilings(tx: Pick<Transaction, "get">, workspaceId: string, termId: string, runId: string): Promise<DocumentReference[]> {
  const snaps = await tx.get(pendingCol().where("workspaceId", "==", workspaceId).where("termId", "==", termId).where("runId", "==", runId));
  return snaps.docs.map((d) => d.ref);
}

/** When a "filing pending" record (its createdAt as fromSnap gives it, an ISO string) becomes overdue, in ms: 0 for a
 *  time that does not parse, so such a record reads as overdue (a gap shown, and dismissible). listArchivePending and
 *  dismissTermFilingGaps both ask it, so what the page shows as a gap is what "Dismiss all for this term" takes. */
export const pendingDeadlineMs = (createdAt: string): number => {
  const created = Date.parse(createdAt);
  return Number.isFinite(created) ? created + FILING_DEADLINE_MS : 0;
};

/** Every output of the workspace still to be filed, newest first, each saying whether its filing is overdue (past
 *  FILING_DEADLINE_MS from the run's creation or Mark final: a gap, not a filing in progress). */
export async function listArchivePending(workspaceId: string, now = serverNow()): Promise<ArchivePending[]> {
  const snaps = await pendingCol().where("workspaceId", "==", workspaceId).get();
  return snaps.docs
    .map((d) => {
      const row = fromSnap<Omit<ArchivePending, "overdue" | "deadlineAt">>(d);
      const deadline = pendingDeadlineMs(row.createdAt);
      return { ...row, deadlineAt: new Date(deadline).toISOString(), overdue: deadline <= now };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 200);
}

/** The workspace a gap or pending record belongs to ("" when there is none; 1 or 2 reads), for the operator, who owns
 *  no workspace (as archiveWorkspaceOf for a filed document). */
export async function archiveGapWorkspaceOf(id: string): Promise<string> {
  const gap = await adminDb().collection(FAILURES).doc(checkId(id, "gap id")).get();
  const ws = gap.exists ? gap.get("workspaceId") : (await pendingCol().doc(id).get()).get("workspaceId");
  return typeof ws === "string" ? ws : "";
}

/**
 * Dismiss a gap (archive_failures) or an overdue pending record (archive_pending) that will never be re-filed (a
 * program dropped from the term, a deleted term's run): the record goes, with a chain entry saying who dismissed what
 * and why it was there, in one transaction. 404 for a record of another workspace or none at all; 409 for a pending
 * record still inside its deadline (a filing in progress, 2026-11-19). A dismissal is a person's own change, so at the
 * day's activity limit it is refused (429) like every other.
 */
export async function dismissArchiveFailure(user: User, workspaceId: string, id: string): Promise<{ id: string; pending: boolean }> {
  checkId(id, "gap id");
  return adminDb().runTransaction(async (tx) => {
    const gapRef = adminDb().collection(FAILURES).doc(id);
    let snap = await tx.get(gapRef);
    let pending = false;
    if (!snap.exists) {
      snap = await tx.get(pendingCol().doc(id));
      pending = true;
    }
    if (!snap.exists || snap.get("workspaceId") !== workspaceId) throw new HttpError(404, GAP_GONE);
    // 2026-11-19 (review of #146): a pending record still inside its deadline is a filing in progress, not a gap. It
    // used to be deleted here: if that filing then failed with the tab closed, no gap was ever shown for the output.
    // After the workspace check, so another workspace's record stays 404; the rule is the listing's (pendingDeadlineMs)
    if (pending && pendingDeadlineMs(fromSnap<{ createdAt: string }>(snap).createdAt) > serverNow()) throw new HttpError(409, STILL_FILING);
    const d = snap.data() ?? {};
    const termId = typeof d.termId === "string" ? d.termId : "";
    const runId = typeof d.runId === "string" ? d.runId : "";
    const program = typeof d.program === "string" ? d.program : ALL_PROGRAMS;
    const kind = typeof d.kind === "string" ? d.kind : "";
    const filename = typeof d.filename === "string" && d.filename ? d.filename : kind;
    await appendAudit(tx, actorOf(user), {
      type: "workspace.file_gap_dismissed",
      target: { workspaceId, ...(termId ? { termId } : {}), ...(runId ? { runId } : {}), program, file: filename },
      details: { gapId: id, pending, source: typeof d.source === "string" ? d.source : "run", kind, reason: pending ? FILING_UNFINISHED_REASON : cutWhole(String(d.reason ?? ""), 300), unlogged: d.unlogged === true },
    });
    tx.delete(snap.ref);
    return { id, pending };
  });
}

/** At most this many records one "Dismiss all for this term" removes (a transaction holds 500 writes; the chain entry
 *  takes a few of them). A term with more is dismissed again for the rest (the answer says `more`). */
const TERM_GAPS_DISMISS_MAX = 400;
export const TERM_GAPS_NONE = "No filing gaps are listed for this term.";
/** The 404 of one gap's dismissal (failures/[id]): no such record, or another workspace's. */
export const GAP_GONE = "This filing gap is no longer listed.";
/** The 409 of one dismissal (failures/[id]): a pending record still inside its deadline, so not yet a gap. */
export const STILL_FILING = "This file is still being filed.";
/** The most the bulk dismissal's chain details may take (canonical JSON characters), under audit-chain.ts DETAILS_MAX
 *  (8,000) with room to spare, so its counts are never replaced by {truncated, bytes}. */
export const TERM_GAPS_DETAILS_MAX = 6_000;

/** The workspace a term's gaps belong to ("" when it has none on record; 1 or 2 reads), for the operator, who owns no
 *  workspace (as archiveGapWorkspaceOf for one gap). The term itself may be deleted: its gaps keep its id. */
export async function termGapsWorkspaceOf(termId: string): Promise<string> {
  checkId(termId, "term id");
  const first = async (col: CollectionReference) => (await col.where("termId", "==", termId).limit(1).get()).docs[0]?.get("workspaceId") as unknown;
  const ws = (await first(adminDb().collection(FAILURES))) ?? (await first(pendingCol()));
  return typeof ws === "string" ? ws : "";
}

/**
 * 2026-11-14 (the owner: "every document is marked as not stored under Files"): dismiss every filing gap of one term
 * at once, with the term's "filing pending" records past their deadline (one still inside it is a filing in progress
 * and stays). The test terms built on previews before PR #132 left hundreds of gaps on the real workspace (their
 * engine call got Vercel Deployment Protection's 401, and the filing then stopped after 3 failures in a row), each with
 * its own Dismiss. Guarded and recorded like dismissArchiveFailure: one chain entry (workspace.file_gaps_dismissed)
 * with the counts and the first files, in the same transaction as the deletes. 404 when the term has none on record.
 */
export async function dismissTermFilingGaps(user: User, workspaceId: string, termId: string): Promise<TermGapsDismissed> {
  checkId(termId, "term id");
  const now = serverNow();
  return adminDb().runTransaction(async (tx) => {
    const gapSnaps = await tx.get(adminDb().collection(FAILURES).where("workspaceId", "==", workspaceId).where("termId", "==", termId).limit(TERM_GAPS_DISMISS_MAX + 1));
    // Codex review (#145): every pending record of the term, then the overdue ones, so a filing still running never
    // fills a read window and hides an overdue record behind it (the cap applies to what is dismissed). A term's
    // pending records are its unfinished filings only (each filing deletes its own), as listArchivePending reads them
    const pendSnaps = await tx.get(pendingCol().where("workspaceId", "==", workspaceId).where("termId", "==", termId));
    // fromSnap: the stored createdAt is a Timestamp, and the rule reads it as the ISO string the listing does
    const overdue = pendSnaps.docs.filter((d) => pendingDeadlineMs(fromSnap<{ createdAt: string }>(d).createdAt) <= now);
    const all = [...gapSnaps.docs.map((d) => ({ d, pending: false })), ...overdue.map((d) => ({ d, pending: true }))];
    if (!all.length) throw new HttpError(404, TERM_GAPS_NONE);
    const take = all.slice(0, TERM_GAPS_DISMISS_MAX);
    // EGM review (#145): the names as the Files page showed them (gapLabel: the program where it tells two apart), the
    // runs, and the gaps recorded at the day's activity limit (no workspace.file_failed entry of their own: this entry
    // is their trace on the chain), at most 20 of each
    // round 9: each cut before a character, never inside one (choices.ts cutWhole)
    const text = (v: unknown, max: number) => (typeof v === "string" ? cutWhole(v, max) : "");
    const names = (xs: typeof take) => [...new Set(xs.map(({ d }) => cutWhole(gapLabel({ kind: text(d.get("kind"), 120), program: text(d.get("program"), 60), filename: text(d.get("filename"), 120) }), 120)))].slice(0, 20);
    const unlogged = take.filter(({ d, pending }) => !pending && d.get("unlogged") === true);
    const gaps = take.filter((x) => !x.pending).length;
    const pending = take.length - gaps;
    const more = all.length > take.length;
    const details: { gaps: number; pending: number; files: string[]; runs: string[]; unlogged: number; unloggedFiles?: string[]; more: boolean } = {
      gaps,
      pending,
      files: names(take),
      runs: [...new Set(take.map(({ d }) => text(d.get("runId"), 64)).filter(Boolean))].slice(0, 20),
      unlogged: unlogged.length,
      ...(unlogged.length ? { unloggedFiles: names(unlogged) } : {}),
      more,
    };
    // EGM review (#145, round 2): the counts reach the chain whole. Past the chain's limit (audit-chain.ts DETAILS_MAX)
    // the whole details become {truncated, bytes}, and a recorded name or run id is whatever a client sent (JSON
    // escaping can double a name's length), so the longest list is halved until the details fit
    const lists = ["files", "runs", "unloggedFiles"] as const;
    while (canonicalJson(details).length > TERM_GAPS_DETAILS_MAX) {
      const longest = lists.filter((k) => details[k]?.length).sort((a, b) => canonicalJson(details[b]).length - canonicalJson(details[a]).length)[0];
      if (!longest) break;
      details[longest] = details[longest]!.slice(0, Math.floor(details[longest]!.length / 2));
    }
    await appendAudit(tx, actorOf(user), { type: "workspace.file_gaps_dismissed", target: { workspaceId, termId }, details });
    for (const { d } of take) tx.delete(d.ref);
    return { termId, gaps, pending, more };
  });
}

/** The gaps a filed document closes (targeted equality queries, usually empty, instead of a scan of every failure of
 *  the workspace per filed document). 2026-11-05 (Set B QA): keyed by what survives across attempts. A term's
 *  uploaded workbook or table file (source upload): the same term and kind, whatever the file was named (every filed
 *  name carries a timestamp, so the old filename key never matched and an upload's gap was shown for ever). A run's
 *  output (source run or export): the same term, kind and program folder, whatever the run (a later Build files the
 *  same kinds under Year then Program, as the notice promises; the old run-id key kept run #3's gap through run #4's
 *  filing). A document of no term: its exact name. */
async function clearMatchingArchiveFailures(opts: {
  workspaceId: string;
  source: ArchiveFile["source"];
  termId: string;
  kind: string;
  program: string;
  filename: string;
}): Promise<void> {
  const col = adminDb().collection(FAILURES).where("workspaceId", "==", opts.workspaceId);
  const byTerm = opts.termId && opts.kind ? col.where("termId", "==", opts.termId).where("kind", "==", opts.kind) : null;
  const q = !byTerm ? col.where("filename", "==", opts.filename) : opts.source === "upload" ? byTerm : byTerm.where("program", "==", opts.program);
  const snaps = await q.limit(50).get();
  if (!snaps.size) return;
  const batch = adminDb().batch();
  for (const d of snaps.docs) batch.delete(d.ref);
  await batch.commit();
}

export async function getArchiveFile(workspaceId: string, id: string): Promise<ArchiveFile> {
  const snap = await archiveRef(id).get();
  if (!snap.exists) throw new HttpError(404, "File not found.");
  const row = fromSnap<ArchiveFile>(snap);
  if (row.workspaceId !== workspaceId || row.deleted) throw new HttpError(404, "File not found.");
  return row;
}

/** Round 10 review: the workspace a filed document belongs to ("" when there is none; 1 read), for the operator, who
 *  owns no workspace: what it opens or deletes is looked up there, never in the first of everyone's. */
export async function archiveWorkspaceOf(id: string): Promise<string> {
  const ws = (await archiveRef(id).get()).get("workspaceId");
  return typeof ws === "string" ? ws : "";
}

export async function readArchiveBytes(workspaceId: string, id: string): Promise<{ file: ArchiveFile; bytes: Buffer }> {
  const file = await getArchiveFile(workspaceId, id);
  return { file, bytes: await readBytes(file) };
}

export async function deleteArchiveFile(user: User, workspaceId: string, id: string): Promise<void> {
  const file = await getArchiveFile(workspaceId, id);
  // the chain's entry, the deleted flag and the archive log in one transaction, BEFORE the bytes go (a failed
  // entry leaves the file as it was; the bytes' removal after a committed delete stays best effort, as before)
  await adminDb().runTransaction(async (tx) => {
    await appendAudit(tx, actorOf(user), {
      type: "workspace.file_deleted",
      target: { workspaceId, ...(file.termId ? { termId: file.termId } : {}), ...(file.runId ? { runId: file.runId } : {}), program: file.program, file: file.filename },
      details: { fileId: id, year: file.year, source: file.source, kind: file.kind, size: file.size },
    });
    tx.update(archiveRef(id), { deleted: true, deletedBy: user.email, deletedAt: FieldValue.serverTimestamp() });
    tx.set(adminDb().collection(LOG).doc(), {
      ts: FieldValue.serverTimestamp(),
      actor: user.email,
      action: "delete",
      fileId: id,
      filename: file.filename,
      year: file.year,
      program: file.program,
      source: file.source,
    });
  });
  await deleteBytes(file);
}

/** Round 10 (L5): a workspace's filed documents as markTermArchives reads them, once per call or once per sweep. */
export type WorkspaceFileDoc = { ref: DocumentReference; data: DocumentData };
/** Round 10 (L5): every filed document of the workspace (one read per document). */
export async function workspaceFileDocs(workspaceId: string): Promise<WorkspaceFileDoc[]> {
  return (await filesCol().where("workspaceId", "==", workspaceId).get()).docs.map((d) => ({ ref: d.ref, data: d.data() }));
}
const TERM_FILES_BATCH = 450; // round 10 (L5): a Firestore batch takes at most 500 writes

/** An archived or deleted term's files move to its folder: the files that name the term, and older ones without a
 *  term whose name starts with the term's. Round 10 (L5): the workspace's files are read once (a sweep over many terms
 *  passes `files` in, read once for all of them, and they are kept up to date as the moves commit), only the files not
 *  already there are written, in batches under Firestore's 500 writes (one batch for everything failed past 500 files,
 *  and the hourly sweep with it). Returns how many files moved. */
export async function markTermArchives(
  workspaceId: string,
  termId: string,
  termStatus: "archived" | "deleted",
  termName = "",
  files?: WorkspaceFileDoc[],
): Promise<number> {
  const all = files ?? (await workspaceFileDocs(workspaceId));
  const prefix = safePart(termName || termId);
  const folder = archivedFolderName(termStatus, termName || termId);
  const moves: { doc: WorkspaceFileDoc; patch: Record<string, unknown> }[] = [];
  for (const doc of all) {
    const d = doc.data;
    const existingTerm = String(d.termId ?? "");
    // the term's own files (deleted ones too), and a file with no term (not deleted) named after it
    const mine = existingTerm === termId || (!existingTerm && !d.deleted && !!prefix && String(d.filename ?? "").startsWith(`${prefix}-`));
    if (!mine) continue;
    const nextTermId = termId || existingTerm || "";
    if (d.termStatus === termStatus && d.program === folder && existingTerm === nextTermId) continue; // already there
    // round 9: the folder the file was in before (its program), kept once, so a restore can put it back; a file already
    // in an archived or deleted folder (re-foldered before round 9) keeps none, and a restore files it under All programs
    const program = String(d.program ?? "");
    const keep = typeof d.programBefore !== "string" && program && !inTermStatusFolder(program, String(d.termStatus ?? ""));
    moves.push({ doc, patch: { termStatus, program: folder, termId: nextTermId, ...(keep ? { programBefore: program } : {}) } });
  }
  for (let i = 0; i < moves.length; i += TERM_FILES_BATCH) {
    const part = moves.slice(i, i + TERM_FILES_BATCH);
    const batch = adminDb().batch();
    for (const { doc, patch } of part) batch.update(doc.ref, patch);
    await batch.commit();
    for (const { doc, patch } of part) Object.assign(doc.data, patch); // the next term of a sweep sees them moved
  }
  return moves.length;
}

/** A folder markTermArchives made (an archived term's, or Deleted terms), not a program's own. */
const inTermStatusFolder = (program: string, termStatus: string): boolean => isDeletedTermsFolder(program, termStatus) || program.startsWith("Archived · ");

const RESTORE_BATCH = 450; // round 9 review: a Firestore batch takes at most 500 writes

/** Round 9: a restored term's files go back where they were (History › Deleted terms › Restore, store.restoreTerm): an
 *  open or final term's files to the folder markTermArchives kept (`programBefore`, else All programs, for a term
 *  deleted before round 9), an archived term's to its archived folder. termStatus follows the term. Returns how many
 *  files moved. Round 9 review: it can run again (the Files sweep finishes a move that failed after the term was
 *  restored): it moves only the files still in the Deleted terms folder (an archived term's: not yet in its archived
 *  folder), in batches under Firestore's 500 writes. */
export async function restoreTermArchives(workspaceId: string, termId: string, status: "open" | "final" | "archived", termName = ""): Promise<number> {
  const folder = archivedFolderName("archived", termName || termId);
  const byTerm = await filesCol().where("workspaceId", "==", workspaceId).where("termId", "==", termId).get();
  const docs = byTerm.docs.filter(
    (d) => !d.get("deleted") && (status === "archived" ? d.get("termStatus") !== "archived" || d.get("program") !== folder : d.get("termStatus") === "deleted"),
  );
  for (let i = 0; i < docs.length; i += RESTORE_BATCH) {
    const batch = adminDb().batch();
    for (const d of docs.slice(i, i + RESTORE_BATCH)) {
      const before = d.get("programBefore");
      const program = status === "archived" ? folder : typeof before === "string" && before ? before : ALL_PROGRAMS;
      batch.update(d.ref, { termStatus: status, program, ...(status === "archived" ? {} : { programBefore: null }) });
    }
    await batch.commit();
  }
  return docs.length;
}

export async function scrubUnsafeArchives(_user: User, _workspaceId: string): Promise<{ deleted: string[] }> {
  // Staff keep real IDs and names. This used to delete filed copies; it is now a no-op.
  void _user;
  void _workspaceId;
  return { deleted: [] };
}

/** Archived / deleted terms are re-foldered when their status changes (patchTerm), and restored ones by restoreTerm;
 *  this sweep is a safety net, so it runs at most once an hour per instance and workspace instead of on every Files
 *  load. */
const repairedAt = new Map<string, number>();
/** Round 9 review: the next Files load runs the sweep whatever the hour (store.restoreTerm, after a failed file move). */
export const forgetArchiveRepair = (workspaceId: string): void => void repairedAt.delete(workspaceId);

export async function repairTermArchiveFolders(workspaceId: string): Promise<void> {
  if ((repairedAt.get(workspaceId) ?? 0) > Date.now() - 60 * 60 * 1000) return;
  repairedAt.set(workspaceId, Date.now());
  const terms = await adminDb().collection("terms").where("workspaceId", "==", workspaceId).get();
  // round 10 (L5): the workspace's files read once for every archived or deleted term (it was once per term), and only
  // when there is one
  let files: WorkspaceFileDoc[] | null = null;
  for (const d of terms.docs) {
    const status = d.get("status");
    // round 9 review: a restored open or final term whose file move failed (store.restoreTerm) gets it finished here
    if ((status === "open" || status === "final") && d.get("restoredAt")) {
      await restoreTermArchives(workspaceId, d.id, status, String(d.get("name") ?? d.id));
      files = null; // those moves are not in a list read before them
    }
    if (status !== "deleted" && status !== "archived") continue;
    files ??= await workspaceFileDocs(workspaceId);
    await markTermArchives(workspaceId, d.id, status, String(d.get("name") ?? d.id), files);
  }
}

export function filesForZip(files: ArchiveFile[], year?: number, program?: string): ArchiveFile[] {
  return files.filter((f) => (year === undefined || f.year === year) && (program === undefined || f.program === program));
}

export function zipPath(file: ArchiveFile): string {
  // 2026-11-02 (SEC-001): each part cleaned, so a name filed before the check can't climb out of the folder either
  return `${Number(file.year) || "files"}/${zipPart(file.program, "All programs")}/${zipPart(file.filename)}`;
}

export function isoNow(ts: unknown): string {
  if (typeof ts === "string") return ts;
  return new Date().toISOString();
}

export function asArchiveFile(raw: Record<string, unknown>): ArchiveFile {
  return {
    id: String(raw.id ?? ""),
    year: Number(raw.year),
    program: String(raw.program ?? ALL_PROGRAMS),
    filename: String(raw.filename ?? ""),
    contentType: String(raw.contentType ?? ""),
    size: Number(raw.size ?? 0),
    source: (raw.source as ArchiveFile["source"]) ?? "manual",
    kind: String(raw.kind ?? ""),
    termId: String(raw.termId ?? ""),
    runId: String(raw.runId ?? ""),
    versionId: typeof raw.versionId === "string" ? raw.versionId : null,
    versionNumber: typeof raw.versionNumber === "number" ? raw.versionNumber : null,
    workspaceId: String(raw.workspaceId ?? ""),
    storagePath: String(raw.storagePath ?? ""),
    backend: raw.backend === "firestore" ? "firestore" : "storage",
    latest: !!raw.latest,
    deleted: !!raw.deleted,
    termStatus: String(raw.termStatus ?? "open"),
    createdBy: String(raw.createdBy ?? ""),
    createdAt: String(raw.createdAt ?? ""),
  };
}

void Timestamp;
void plain;
