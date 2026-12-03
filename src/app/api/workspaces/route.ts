import { json, requireRole, route } from "@/lib/firebaseAdmin";
import { listWorkspaces } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req) => {
  const user = await requireRole(req, "viewer");
  return json({ workspaces: await listWorkspaces(user) });
});
