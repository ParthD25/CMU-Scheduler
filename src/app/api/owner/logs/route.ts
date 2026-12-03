import { failureFilterOf, listFailures } from "@/lib/failure-log";
import { json, requireOwnerPowers, route } from "@/lib/firebaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Records › Logs (2026-11-09): the failure log, newest first, 50 at a time, for the App owner, co-owners and the
 *  platform operator (everyone else 403). `?area=` one area, `?resolved=open|resolved|all` (open by default), `?before=`
 *  the last id of the page before. Read only: no entry is written for a look (src/lib/failure-log.ts). */
export const GET = route(async (req) => {
  await requireOwnerPowers(req);
  const params = new URL(req.url).searchParams;
  return json(await listFailures(failureFilterOf(params), params.get("before") || null));
});
