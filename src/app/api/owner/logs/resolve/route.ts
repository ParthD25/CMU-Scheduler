import { setFailuresResolved } from "@/lib/failure-log";
import { json, readBody, requireOwnerPowers, route } from "@/lib/firebaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Records › Logs (2026-11-09): mark entries resolved, or open again (`resolved: false`), by `ids` (at most 200) or
 *  `all` of an area's (or every area's) entries, 200 at a time (`more` says to send it again). The App owner, co-owners
 *  and the platform operator only. Writes failure_log/ only: the Logs are not the activity record. */
export const POST = route(async (req) => {
  const user = await requireOwnerPowers(req);
  return json(await setFailuresResolved(user, await readBody(req, 16_000)));
});
