import { json, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { getVersion } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route<{ termId: string; runId: string; versionId: string }>(async (req, { termId, runId, versionId }) => {
  const user = await requireRole(req, "viewer");
  const term = await requireTermAccess(user, termId);
  return json(await getVersion(term.id, runId, versionId));
});
