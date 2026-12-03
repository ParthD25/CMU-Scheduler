import { json, readBody, requireRole, route } from "@/lib/firebaseAdmin";
import { getProgramRecipients, patchProgramRecipients } from "@/lib/program-recipients";
import { assertCurrentMember, defaultWorkspaceId } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Settings › Advisor addresses: the To / CC per program remembered for every term of the workspace (text for the
 *  ready-to-paste message on Export; the app sends no email). The workspace is the caller's own (round 10 review: the
 *  operator names one, `?workspaceId` / `workspaceId` in the body, checked; without it, none). */
export const GET = route(async (req) => {
  const user = await requireRole(req, "viewer");
  const workspaceId = await defaultWorkspaceId(user, new URL(req.url).searchParams.get("workspaceId"));
  // 2026-11-02 (SEC-003): the members doc itself, so an address list isn't read from a 30 s memo after a removal
  if (workspaceId) await assertCurrentMember(user, workspaceId);
  return json(await getProgramRecipients(workspaceId));
});

/** One transaction with its settings.email_program_recipients chain entry (program-recipients.ts). */
export const PATCH = route(async (req) => {
  const user = await requireRole(req, "editor");
  const body = await readBody(req);
  return json(await patchProgramRecipients(user, await defaultWorkspaceId(user, body.workspaceId), body));
});
