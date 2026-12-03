import { json, readBody, requireRole, route } from "@/lib/firebaseAdmin";
import { createTerm, listTerms } from "@/lib/store";
import { resolveWorkspaceId } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `?deleted=1` (super admin): the soft-deleted terms instead, so who deleted what stays visible in the app. */
export const GET = route(async (req) => {
  const deleted = new URL(req.url).searchParams.get("deleted") === "1";
  const user = await requireRole(req, deleted ? "superadmin" : "viewer");
  return json({ terms: await listTerms(user, { deleted }) });
});

export const POST = route(async (req) => {
  const user = await requireRole(req, "admin");
  const body = await readBody(req);
  const workspaceId = await resolveWorkspaceId(user, body.workspaceId);
  return json({ term: await createTerm(user, { ...body, workspaceId }) }, 201);
});
