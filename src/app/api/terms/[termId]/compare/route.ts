import { json, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { compare } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** ?a=<runId>:<versionId>&b=<runId>:<versionId> (never Andrew IDs). */
export const GET = route<{ termId: string }>(async (req, { termId }) => {
  const user = await requireRole(req, "viewer");
  const term = await requireTermAccess(user, termId);
  const q = new URL(req.url).searchParams;
  return json(await compare(term.id, q.get("a"), q.get("b")));
});
