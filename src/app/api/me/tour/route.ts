import { json, requireUser, route } from "@/lib/firebaseAdmin";
import { markTourDone } from "@/lib/user-prefs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Round 11: the signed-in staff member finished or dismissed the walkthrough: one merged write to user_prefs/{email}.
 *  No body (the version is the server's TOUR_VERSION; the address comes from the token, never the request); idempotent;
 *  not in the audit chain (a UI preference, like the Help toggle). Advisors have their own view and no tour, so the
 *  gate is the one every staff read uses (requireUser: no role → noAccessError, advisor → ADVISOR_NOT_STAFF). */
export const POST = route(async (req) => {
  const user = await requireUser(req);
  await markTourDone(user.email);
  return json({ ok: true, tourDone: true });
});
