import { checkAdvisorAccess } from "@/lib/advisor-store";
import { HttpError, json, readBody, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Export › message preview: which addresses have active advisor access for this program and
 *  term, and the site the sign-in line links to (the email route's own rule: this request's origin; round 6 dropped
 *  APP_URL). */
export const POST = route(async (req) => {
  const user = await requireRole(req, "editor");
  const body = await readBody(req);
  const emails = Array.isArray(body.emails) ? body.emails.filter((e): e is string => typeof e === "string").slice(0, 40) : [];
  const program = typeof body.program === "string" ? body.program.trim().slice(0, 40) : "";
  if (!program) throw new HttpError(400, "program is required.");
  const term = await requireTermAccess(user, String(body.termId ?? ""));
  const site = new URL(req.url).origin;
  return json({ checks: await checkAdvisorAccess(emails, program, term), site });
});
