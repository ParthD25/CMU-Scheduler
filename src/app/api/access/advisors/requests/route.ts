import { advisorRequestsAcrossTerms } from "@/lib/advisor-store";
import { json, requireRole, route } from "@/lib/firebaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The Advisors tab's queue (round 10, A4): admin (the live terms of the workspaces they manage) or super admin (every
 *  one). The pending advisor change requests, newest term first; decisions go through POST /api/terms/{t}/requests. */
export const GET = route(async (req) => {
  const user = await requireRole(req, "admin");
  return json(await advisorRequestsAcrossTerms(user));
});
