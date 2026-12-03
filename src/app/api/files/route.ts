import { checkId, HttpError, json, requireRole, requireTermAccess, requireUser, route, type SignedIn } from "@/lib/firebaseAdmin";
import {
  ARCHIVE_MAX_BYTES,
  createArchiveFile,
  isTransientFilingError,
  listArchiveFailures,
  listArchiveFiles,
  listArchivePending,
  recordArchiveFailure,
  repairTermArchiveFolders,
  scrubUnsafeArchives,
} from "@/lib/archive";
import { cutWhole } from "@/lib/choices";
import { isOperator } from "@/lib/operator";
import { HALF_REFUSAL, loneHalfIn, withoutCutHalf } from "@/lib/store";
import { assertCurrentMember, defaultWorkspaceId, listWorkspaces, memberRole, resolveWorkspaceId } from "@/lib/workspaces";
import type { ArchiveFile } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// JSON+base64 is ~4/3 of the decoded file. Cap at Vercel's 4.5 MB body so a 3 MB file still posts.
const MAX_JSON = Math.min(4_500_000, Math.ceil((ARCHIVE_MAX_BYTES * 4) / 3) + 200_000);

async function readArchiveBody(req: Request): Promise<Record<string, unknown>> {
  if (Number(req.headers.get("content-length") ?? 0) > MAX_JSON) {
    throw new HttpError(413, `This file is larger than ${Math.round(ARCHIVE_MAX_BYTES / (1024 * 1024))} MB.`);
  }
  const buf = Buffer.from(await req.arrayBuffer());
  if (buf.length > MAX_JSON) throw new HttpError(413, `This file is larger than ${Math.round(ARCHIVE_MAX_BYTES / (1024 * 1024))} MB.`);
  let body: unknown;
  try {
    body = JSON.parse(buf.toString("utf8"));
  } catch {
    throw new HttpError(400, "The request body must be JSON.");
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "The request body must be a JSON object.");
  }
  return body as Record<string, unknown>;
}

/** Where a filed document goes. A file of a term goes to that term's workspace once the caller is shown to edit it
 *  (any workspace field is ignored: the term decides). A file of no term goes to the workspace the request names (one
 *  of the caller's, else 404), or to the caller's only workspace; with two or more and none named it is refused rather
 *  than guessed (Codex audit: the old "own, else first" filed a second workspace's term under the first). The operator
 *  has every workspace, so it must name one. Final and archived terms still take files (exports of a FINAL run). */
async function filingWorkspaceId(user: SignedIn, termId: unknown, workspaceId: unknown): Promise<string> {
  if (typeof termId === "string" && termId) {
    return (await requireTermAccess(user, checkId(termId, "term id"), { edit: true, allowDeleted: true })).workspaceId;
  }
  if (typeof workspaceId === "string" && workspaceId) {
    if (isOperator(user)) return resolveWorkspaceId(user, workspaceId);
    // the members doc, read fresh (as requireTermAccess does): the 30 s workspace-list memo is per instance, so a member
    // just removed on another instance could otherwise still file here
    const id = checkId(workspaceId, "workspace id");
    if (!(await memberRole(id, user.email))) throw new HttpError(404, "Workspace not found.");
    return id;
  }
  const list = isOperator(user) ? [] : await listWorkspaces(user);
  if (list.length === 1) return assertCurrentMember(user, list[0].id); // SEC-003: the members doc, not the 30 s memo
  throw new HttpError(400, "Choose the term or the workspace to file this in.");
}

/** `?failures=1`: only the filing failures and (2026-11-05) the run outputs still pending, each saying whether its
 *  filing is overdue (the post-build notice polls this while a filing is in progress; two small queries).
 *  `?termId=<id>`: one term's documents (History's Documents panel, the Files page's term filter): the term must be
 *  one of the caller's workspaces (another workspace's term is 404, as everywhere), a deleted or archived term still
 *  lists its files, and no folder sweep runs. Without a term, the caller's own workspace (round 10 review: the
 *  operator names one, `?workspaceId`, checked; without it the answer is a 400, never the first of everyone's). */
export const GET = route(async (req) => {
  const user = await requireUser(req);
  const url = new URL(req.url);
  const termId = url.searchParams.get("termId");
  if (termId !== null) {
    const term = await requireTermAccess(user, checkId(termId, "term id"), { allowDeleted: true });
    return json({ files: await listArchiveFiles(term.workspaceId, term.id), failures: [], pending: [], workspaceId: term.workspaceId, scrubbed: [] });
  }
  const workspaceId = await defaultWorkspaceId(user, url.searchParams.get("workspaceId"));
  if (!workspaceId && isOperator(user)) throw new HttpError(400, "Choose the workspace whose files to show.");
  if (!workspaceId) return json({ files: [], failures: [], pending: [] });
  await assertCurrentMember(user, workspaceId); // 2026-11-02 (SEC-003): the membership row itself, not the 30 s memo
  if (url.searchParams.get("failures") === "1") {
    return json({ files: [], failures: await listArchiveFailures(workspaceId), pending: await listArchivePending(workspaceId), workspaceId, scrubbed: [] });
  }
  await repairTermArchiveFolders(workspaceId).catch(() => undefined);
  const scrub = await scrubUnsafeArchives(user, workspaceId).catch(() => ({ deleted: [] as string[] }));
  return json({
    files: await listArchiveFiles(workspaceId),
    failures: await listArchiveFailures(workspaceId),
    pending: await listArchivePending(workspaceId),
    workspaceId,
    scrubbed: scrub.deleted,
  });
});

export const POST = route(async (req) => {
  const user = await requireRole(req, "editor");
  const body = await readArchiveBody(req);
  // round 8 (review of PR 170): a program, a file name, a kind or a reason with a lone half of a surrogate pair was
  // answered "Could not file this document." and nothing was stored, the record of a missing file included: refused in
  // words before anything is read or written. A missing file's reason, which the page cut at 300 UTF-16 units
  // (auto-archive.ts; a tab opened before round 8 still cuts it so), may end in half an emoji: kept up to it
  if (typeof body.reason === "string") body.reason = withoutCutHalf(body.reason);
  if (loneHalfIn(body)) throw new HttpError(400, HALF_REFUSAL);
  const workspaceId = await filingWorkspaceId(user, body.termId, body.workspaceId);
  const source: ArchiveFile["source"] =
    body.source === "run" || body.source === "export" || body.source === "upload" ? body.source : "manual";
  const common = {
    year: Number(body.year),
    program: String(body.program ?? ""),
    filename: String(body.filename ?? ""),
    source,
    termId: typeof body.termId === "string" ? body.termId : undefined,
    runId: typeof body.runId === "string" ? body.runId : undefined,
    kind: typeof body.kind === "string" ? body.kind : undefined,
    workspaceId,
  };
  // PR #131 review (Codex): the batch of "filing pending" records a gap report answers for (draft or FINAL), as the
  // browser was filing it; a report without the field (a tab opened before the field existed) answers for both
  const gapBatch = typeof body.final === "boolean" ? { final: body.final } : {};
  if (body.failure === true) {
    // The browser could not produce the file at all (e.g. the engine export failed): record the gap, no bytes.
    if (source === "manual") throw new HttpError(400, "Nothing to file.");
    // round 8: cut before a character, never inside an emoji (a cut by UTF-16 unit kept half of one, stored as U+FFFD)
    const reason = cutWhole(String(body.reason ?? "Could not produce this file."), 300);
    // 2026-11-05: a record that could not be written because the chain was busy or at the quota is answered as such
    // (503, its own words), so the browser tries again instead of the gap going unrecorded
    const failure = await recordArchiveFailure(user, { ...common, ...gapBatch, reason }).catch((err: unknown) => {
      if (isTransientFilingError(err)) throw err;
      return null;
    });
    return json({ filed: false, error: reason, failure }, 200);
  }
  try {
    const { unchanged, ...file } = await createArchiveFile(user, {
      ...common,
      contentType: typeof body.contentType === "string" ? body.contentType : undefined,
      data: String(body.data ?? ""),
      inputHash: typeof body.inputHash === "string" ? body.inputHash : undefined,
      // round 10 (F5): the version of runId the file was made from (checked in createArchiveFile; no extra read)
      versionId: typeof body.versionId === "string" ? body.versionId : undefined,
      versionNumber: typeof body.versionNumber === "number" ? body.versionNumber : undefined,
      // 2026-11-05: a FINAL run's output clears the FINAL batch's "filing pending" record, not a draft one's
      final: body.final === true,
    });
    return json({ file, unchanged: !!unchanged }, unchanged ? 200 : 201);
  } catch (err) {
    // 2026-11-05 (Set B QA): a failure that passes (the chain head busy past the retries, the daily quota, the
    // activity log's refusals) is answered with its status and words (503 / 429, errorResponse), never written down
    // as a gap with "Could not file this document.": the browser retries it (withFilingRetry), and recording it would
    // append to the same busy chain. A request that is wrong (HttpError) is the gap that is recorded.
    if (source === "manual" || isTransientFilingError(err)) throw err;
    const reason = err instanceof HttpError ? err.message : "Could not file this document.";
    // the filing's own batch (`final`, as createArchiveFile was given it)
    const failure = await recordArchiveFailure(user, { ...common, final: body.final === true, reason }).catch((e: unknown) => {
      if (isTransientFilingError(e)) throw e;
      return null;
    });
    return json({ filed: false, error: reason, failure }, 200);
  }
});
