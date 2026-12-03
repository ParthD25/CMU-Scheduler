import { json, requireOwnerPowers, route } from "@/lib/firebaseAdmin";
import { integrityAlert } from "@/lib/integrity-alert";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Security T1.9: the App owner's integrity alert, for the banner on every page (1 read). The owner and co-owners only (round 9): anyone else
 *  gets the same refusal whether or not an alert is open, so nobody else learns of it. */
export const GET = route(async (req) => {
  await requireOwnerPowers(req);
  return json(await integrityAlert());
});
