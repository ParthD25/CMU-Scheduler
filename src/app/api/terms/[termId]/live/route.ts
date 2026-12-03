import { staffLive } from "@/lib/edits";
import { json, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The light refetch after the term's live counter moved (round 5 §4): `?run=&version=` from the counter doc,
 *  `?since=` the version the tab shows. Ids only in the query, never an Andrew ID. */
export const GET = route<{ termId: string }>(async (req, { termId }) => {
  const user = await requireRole(req, "viewer");
  const term = await requireTermAccess(user, termId);
  const q = new URL(req.url).searchParams;
  const id = (k: string) => {
    const v = q.get(k);
    return v && /^[A-Za-z0-9]{1,64}$/.test(v) ? v : null;
  };
  return json(await staffLive(term, { run: id("run"), version: id("version"), since: id("since") }, user.email));
});
