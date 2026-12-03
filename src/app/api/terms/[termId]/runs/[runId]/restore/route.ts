import { json, readBody, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { restoreRun } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** New run whose v1 copies this run's head, or (round 10, V3) `fromVersionId`, one of its versions; this run is
 *  untouched. */
export const POST = route<{ termId: string; runId: string }>(async (req, { termId, runId }) => {
  const user = await requireRole(req, "editor");
  // not forWrite: on a final term this is "start a new draft from the FINAL run" (the store refuses archived terms)
  const term = await requireTermAccess(user, termId, { edit: true });
  return json(await restoreRun(user, term, runId, await readBody(req)), 201);
});
