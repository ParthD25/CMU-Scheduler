import { json, readBody, requireRole, route } from "@/lib/firebaseAdmin";
import { assertWorkspaceMember, inviteMember, listMembers, removeMember } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { workspaceId: string };

export const GET = route<P>(async (req, { workspaceId }) => {
  const user = await requireRole(req, "viewer");
  await assertWorkspaceMember(user, workspaceId, "editor");
  return json({ members: await listMembers(workspaceId) });
});

export const POST = route<P>(async (req, { workspaceId }) => {
  const user = await requireRole(req, "editor");
  const body = await readBody(req);
  if (body.action === "remove") {
    await removeMember(user, workspaceId, body.email);
    return json({ members: await listMembers(workspaceId) });
  }
  return json({ member: await inviteMember(user, workspaceId, body.email, body.role) }, 201);
});
