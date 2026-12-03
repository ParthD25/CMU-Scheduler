import { decideChangeRequest, listChangeRequests } from "@/lib/advisor-store";
import { json, readBody, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { termId: string };

/** Staff: every advisor change request of the term, newest first, plus the pending count (the dashboard card). */
export const GET = route<P>(async (req, { termId }) => {
  const user = await requireRole(req, "viewer");
  const term = await requireTermAccess(user, termId);
  return json(await listChangeRequests(term));
});

/** Approve or reject one request. Approve re-checks seats on the current head and saves an ordinary version; on a
 *  final term it answers 409 with the way back in (Undo final or a new draft from the FINAL run). */
export const POST = route<P>(async (req, { termId }) => {
  const user = await requireRole(req, "editor");
  const term = await requireTermAccess(user, termId, { edit: true });
  return json(await decideChangeRequest(user, term, await readBody(req)));
});
