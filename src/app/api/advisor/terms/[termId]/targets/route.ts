import { advisorTargets } from "@/lib/advisor-store";
import { json, readBody, requireAdvisor, route } from "@/lib/firebaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The sections one of the advisor's students may be asked into, with live seats and verdicts. POST: the Andrew ID
 *  travels in the body, never in the URL. A student outside the advisor's programs is a 403. */
export const POST = route<{ termId: string }>(async (req, { termId }) => {
  const user = await requireAdvisor(req);
  return json(await advisorTargets(user, termId, await readBody(req)));
});
