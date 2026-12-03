import { changeAdvisors, listAdvisors } from "@/lib/advisor-store";
import { json, readBody, requireRole, route } from "@/lib/firebaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The Advisors tab (brief 4): admin (their workspaces' advisors) or super admin (all). Emails travel in JSON
 *  bodies, never in the URL. */
export const GET = route(async (req) => {
  const user = await requireRole(req, "admin");
  return json(await listAdvisors(user));
});

/** add (201) / extend / remove one advisor row; the response is the refreshed list. */
export const POST = route(async (req) => {
  const user = await requireRole(req, "admin");
  const body = await readBody(req);
  return json(await changeAdvisors(user, body), body.action === "add" ? 201 : 200);
});
