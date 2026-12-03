import { unresolvedWeek } from "@/lib/failure-log";
import { json, requireOwnerPowers, route } from "@/lib/firebaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The nav's count beside Logs (2026-11-09): entries not marked resolved from the last 7 days, for the App owner,
 *  co-owners and the platform operator. One count read per 1,000 entries, kept a minute per server instance. This
 *  count stands in for an email to the owner: the app sends no email (owner decision, 2026-10-29). */
export const GET = route(async (req) => {
  await requireOwnerPowers(req);
  return json({ unresolvedWeek: await unresolvedWeek() });
});
