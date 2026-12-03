import { HttpError, json, readBody, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { acceptRoomDecisions, decisionsKeyOf, revokeRoomDecisions } from "@/lib/room-decisions-store";
import { roomDecisionsOf } from "@/lib/room-decisions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { termId: string };

/** PR 4b-1: the term's room decisions (Term.roomDecisions) and their key: any staff member who can read the term. */
export const GET = route<P>(async (req, { termId }) => {
  const user = await requireRole(req, "viewer");
  const term = await requireTermAccess(user, termId);
  const roomDecisions = roomDecisionsOf(term.roomDecisions);
  return json({ roomDecisions, decisionsKey: decisionsKeyOf(roomDecisions) });
});

/** PR 4b-1 (Parth's answer 1: editors may accept a room recommendation): `{action: "accept", verdict, accept:
 *  [{id, toRoom?}]}` saves recommendations from a signed room check whose stamp still matches the term (409
 *  stale_room_check otherwise); `{action: "revoke", revoke: [ids]}` takes decisions out, with every decision that
 *  depends on them. Editors and above, open terms only; each decision one chain entry and one audit row
 *  (room-decisions-store.ts). Both answer `{roomDecisions, decisionsKey}` as they now are. */
export const POST = route<P>(async (req, { termId }) => {
  const user = await requireRole(req, "editor");
  const term = await requireTermAccess(user, termId, { forWrite: true });
  const body = await readBody(req);
  switch (body.action) {
    case "accept":
      return json(await acceptRoomDecisions(user, term.id, body));
    case "revoke":
      return json(await revokeRoomDecisions(user, term.id, body));
    default:
      throw new HttpError(400, 'action must be "accept" or "revoke".');
  }
});
