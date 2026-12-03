import { json, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { readTermLog } from "@/lib/version-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Round 10 (V4): the term's versions like `git log --all`, newest first: `{runs, versions, truncated, nextBefore}`.
 *  `?before=<ISO instant>` (a page's `nextBefore`) asks for the page before it, `?limit=` for at most that many
 *  versions (1–200, 100 by default). Staff read only; it writes nothing. src/lib/version-log.ts does the work. */
export const GET = route<{ termId: string }>(async (req, { termId }) => {
  const user = await requireRole(req, "viewer");
  const term = await requireTermAccess(user, termId);
  const q = new URL(req.url).searchParams;
  return json(await readTermLog(term, q.get("before"), q.get("limit")));
});
