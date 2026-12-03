import { json, readBody, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { createRun, listRuns } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { termId: string };

export const GET = route<P>(async (req, { termId }) => {
  const user = await requireRole(req, "viewer");
  const term = await requireTermAccess(user, termId);
  return json({ runs: await listRuns(term.id) });
});

/** A run's body carries every fire-limit record beside its rows (review of #144: at the 1 MB default a build that took
 *  about 3,000 students out of full rooms could not be saved); under the platform's 4.5 MB request limit. */
const RUN_BODY_MAX = 4_000_000;

export const POST = route<P>(async (req, { termId }) => {
  const user = await requireRole(req, "editor");
  const term = await requireTermAccess(user, termId, { forWrite: true });
  return json(await createRun(user, term, await readBody(req, RUN_BODY_MAX)), 201);
});
