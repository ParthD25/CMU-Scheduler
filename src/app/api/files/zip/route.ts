import { actorOf } from "@/lib/audit-actor";
import { appendAuditNow } from "@/lib/audit-chain";
import { HttpError, requireDownload, requireUser, route } from "@/lib/firebaseAdmin";
import { filesForZip, listArchiveFiles, readArchiveBytes, zipPath } from "@/lib/archive";
import { isOperator } from "@/lib/operator";
import { assertCurrentMember, defaultWorkspaceId } from "@/lib/workspaces";
import { writeZipOfFiles } from "@/lib/xlsx";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req) => {
  const user = await requireUser(req);
  requireDownload(user);
  const url = new URL(req.url);
  // the caller's own workspace (round 10 review: the operator names one, `?workspaceId`, never the first of everyone's)
  const workspaceId = await defaultWorkspaceId(user, url.searchParams.get("workspaceId"));
  if (!workspaceId && isOperator(user)) throw new HttpError(400, "Choose the workspace whose files to download.");
  if (!workspaceId) throw new Error("No workspace.");
  await assertCurrentMember(user, workspaceId); // 2026-11-02 (SEC-003): the membership row itself, not the 30 s memo
  const year = url.searchParams.get("year");
  const program = url.searchParams.get("program");
  const all = await listArchiveFiles(workspaceId);
  const picked = filesForZip(
    all,
    year ? Number(year) : undefined,
    program || undefined,
  );
  if (!picked.length) {
    return Response.json({ error: "No files in that folder." }, { status: 404, headers: { "cache-control": "no-store" } });
  }
  const parts = [];
  for (const f of picked) {
    const { bytes } = await readArchiveBytes(workspaceId, f.id);
    parts.push({ name: zipPath(f), data: new Uint8Array(bytes) });
  }
  const zip = await writeZipOfFiles(parts);
  const label = program ? `${year ?? "files"}-${program}` : year ? String(year) : "all-files";
  const zipName = `${label.replace(/[^\w.\-]+/g, "-")}.zip`;
  // the chain's data.export (round 6 §3.1), BEFORE the bytes go out: the archive's name and every file in it
  await appendAuditNow(actorOf(user), {
    type: "data.export",
    target: { workspaceId, file: zipName },
    details: { source: "files_zip", year: year ? Number(year) : null, program: program || null, count: picked.length, size: zip.byteLength, files: picked.map((f) => zipPath(f)).slice(0, 200) },
  });
  return new Response(Buffer.from(zip), {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${zipName}"`,
      "cache-control": "no-store",
    },
  });
});
