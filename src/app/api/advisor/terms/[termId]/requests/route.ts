import { createChangeRequest, withdrawChangeRequest } from "@/lib/advisor-store";
import { HttpError, json, readBody, requireAdvisor, route } from "@/lib/firebaseAdmin";
import { HALF_REFUSAL, loneHalfIn } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** File a change request (201) or withdraw a pending one (`action: "withdraw"`). Rate-limited per advisor. */
export const POST = route<{ termId: string }>(async (req, { termId }) => {
  const user = await requireAdvisor(req);
  const body = await readBody(req);
  // round 7: a reason (or any text) with a lone half of a surrogate pair, which Firestore refuses in a short text (a
  // raw 500): refused in words before anything is read or written (store.ts loneHalfIn)
  if (loneHalfIn(body)) throw new HttpError(400, HALF_REFUSAL);
  if (body.action === "withdraw") return json({ request: await withdrawChangeRequest(user, termId, body) });
  return json({ request: await createChangeRequest(user, termId, body) }, 201);
});
