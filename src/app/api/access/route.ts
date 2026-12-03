import { forgetNoAccess, json, readBody, requireRole, route } from "@/lib/firebaseAdmin";
import { accessEmail } from "@/lib/roles";
import { changeAccess, listAccess } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Super admins only. Emails travel in JSON bodies, never in the URL. */
export const GET = route(async (req) => {
  await requireRole(req, "superadmin");
  return json(await listAccess());
});

export const POST = route(async (req) => {
  const user = await requireRole(req, "superadmin");
  const body = await readBody(req);
  const { workspaceNote } = await changeAccess(user, body);
  const email = accessEmail(body.email) ?? "";
  // this instance answers the new role at once; another instance within a minute (firebaseAdmin AUTH_CACHE_MS), and
  // the person's own open tab at once (its row listener asks /api/me?lite=1&changed=1, which reads the row itself)
  forgetNoAccess(email);
  // the app sends no email: the super admin tells the new staff member themselves (the page says so)
  return json({ ...(await listAccess()), workspaceNote }, body.action === "add" ? 201 : 200);
});
