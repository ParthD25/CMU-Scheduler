import { advisorEdit, myAdvisorChanges } from "@/lib/advisor-store";
import { json, readBody, requireAdvisor, route } from "@/lib/firebaseAdmin";
import { wellCut } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** "My changes" (round 5 §3), or with `?via=ask` "Ask changes": the advisor's own versions of this term's head run. */
export const GET = route<{ termId: string }>(async (req, { termId }) => {
  const user = await requireAdvisor(req);
  return json(await myAdvisorChanges(user, termId, new URL(req.url).searchParams.get("via") === "ask" ? "ask" : null));
});

/** A "Can edit" advisor's direct edit (201): `{ student, course, to, reason, baseVersionId, via? }`, checked on the
 *  current head and saved as its own version. Read only: 403 (use Request a change). */
export const POST = route<{ termId: string }>(async (req, { termId }) => {
  const user = await requireAdvisor(req);
  // round 7: the advisor page cuts an Ask proposal's reason at 500 UTF-16 units and its cited rows at 200, which can
  // cut an emoji in two: that last half goes; any other lone half of a surrogate pair, which Firestore refuses in a
  // short text (a raw 500), is refused in words before anything is read or written (store.ts wellCut)
  return json(await advisorEdit(user, termId, wellCut(await readBody(req))), 201);
});
