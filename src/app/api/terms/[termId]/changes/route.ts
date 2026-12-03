import { cutWhole } from "@/lib/choices";
import { listAskHistory, ownChanges, staffAskApply } from "@/lib/edits";
import { json, permissionsOfUser, readBody, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { wellCut } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { termId: string };

/** `?history=1` (round 8): "What Ask did", the head run's versions applied or undone from Ask, newest first, each with
 *  whether the caller can still undo it (`{ items, canEdit }`). Without it, round 5's "Ask changes": the caller's own
 *  changes applied from Ask in this term's head run, newest 20. Staff see everyone's in History. */
export const GET = route<P>(async (req, { termId }) => {
  const user = await requireRole(req, "viewer");
  const term = await requireTermAccess(user, termId);
  if (new URL(req.url).searchParams.get("history") === "1") {
    const canEdit = permissionsOfUser(user).canEdit;
    return json({ items: await listAskHistory(term, canEdit), canEdit });
  }
  return json({ changes: await ownChanges(term, user, "ask", () => true) });
});

/** Apply ONE proposal (201): `{ student, course, to, reason, baseVersionId }`, re-checked on the current head and saved
 *  as its own version (via "ask", audited ask_change_applied). The Ask drawer's plans go through POST …/versions
 *  (kind batch, via "ask") instead; this single-change form stays for callers that apply one row at a time. */
export const POST = route<P>(async (req, { termId }) => {
  const user = await requireRole(req, "editor");
  const term = await requireTermAccess(user, termId, { edit: true });
  // round 7: a reason or a cited row with a lone half of a surrogate pair was a raw 500 (store.ts wellCut)
  const body = wellCut(await readBody(req));
  // round 8: the reason is kept at 300 UTF-16 units (edits.ts staffAskApply cuts it by unit): cut before a character
  // here, since a whole reason with an emoji at the cut was refused as holding half of one
  if (typeof body.reason === "string") body.reason = cutWhole(body.reason.trim(), 300);
  return json(await staffAskApply(user, term, body), 201);
});
