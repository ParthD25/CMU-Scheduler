import { actorOf } from "@/lib/audit-actor";
import { appendAuditNow } from "@/lib/audit-chain";
import { json, requireDownload, requireRole, requireUser, route } from "@/lib/firebaseAdmin";
import { archiveWorkspaceOf, deleteArchiveFile, getArchiveFile, readArchiveBytes } from "@/lib/archive";
import { isOperator } from "@/lib/operator";
import { assertCurrentMember, listWorkspaces } from "@/lib/workspaces";
import { attachmentHeader, contentTypeFor } from "@/lib/archive-naming";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string };

async function workspaceOf(req: Request, id: string, write = false) {
  const user = write ? await requireRole(req, "editor") : await requireUser(req);
  // round 10 review: the operator owns no workspace (an admin of each), so the file's own (1 more read: the file)
  if (isOperator(user)) return { user, workspaceId: await archiveWorkspaceOf(id) };
  const workspaces = await listWorkspaces(user);
  const workspaceId = workspaces.find((w) => w.role === "owner")?.id ?? workspaces[0]?.id;
  if (!workspaceId) throw new Error("No workspace.");
  return { user, workspaceId: await assertCurrentMember(user, workspaceId) };
}

export const GET = route<P>(async (req, { id }) => {
  const { user, workspaceId } = await workspaceOf(req, id);
  const url = new URL(req.url);
  if (url.searchParams.get("meta") === "1") {
    return json({ file: await getArchiveFile(workspaceId, id) });
  }
  requireDownload(user);
  const { file, bytes } = await readArchiveBytes(workspaceId, id);
  // the chain's data.export (round 6 §3.1), written BEFORE the bytes go out: a failed entry means no file (503)
  await appendAuditNow(actorOf(user), {
    type: "data.export",
    target: { workspaceId, ...(file.termId ? { termId: file.termId } : {}), ...(file.runId ? { runId: file.runId } : {}), program: file.program, file: file.filename },
    details: { source: "files", fileId: file.id, size: bytes.length, contentType: file.contentType || "application/octet-stream", kind: file.kind },
  });
  return new Response(new Uint8Array(bytes), {
    headers: {
      // 2026-11-02 (SEC-002): the type from the allowed extension, and a header any name fits
      "content-type": contentTypeFor(file.filename),
      "content-disposition": attachmentHeader(file.filename),
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
});

export const DELETE = route<P>(async (req, { id }) => {
  const { user, workspaceId } = await workspaceOf(req, id, true);
  await deleteArchiveFile(user, workspaceId, id);
  return json({ ok: true });
});
