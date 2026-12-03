import { HttpError, json, readBody, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { scopedAudit, studentAudit } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { termId: string };

/** PR Q: `{events, truncated, asOf}`, the parts of the term's log a page shows, without reading all of it.
 *  `?runs=<id>[,<id>]`: those runs' acknowledge, export and mark_sent events; `?recent=<n>` (at most 50): the newest n
 *  of each log; `?today=1`: `advisorEditsToday`, the advisors' schedule changes of this New York day (its counter). `asOf` is where the caller's next
 *  `GET …/audit?since=` starts. Same access as GET …/audit: any staff role in the term's workspace, a read-only viewer
 *  included; a super admin also reads a deleted term's (as History › Deleted terms reads its whole log). */
export const GET = route<P>(async (req, { termId }) => {
  const user = await requireRole(req, "viewer");
  const term = await requireTermAccess(user, termId, { allowDeleted: user.role === "superadmin" });
  const q = new URL(req.url).searchParams;
  const runs = q.get("runs");
  const recent = q.get("recent");
  return json(
    await scopedAudit(term.id, {
      runIds: runs ? runs.split(",") : [],
      recent: recent === null ? 0 : Number(recent),
      today: q.get("today") === "1",
    }),
  );
});

/** PR Q (review of eb7414b): `{student}` in the body (an Andrew ID travels in the body, never the URL): that student's
 *  events of the staff and advisor logs, for Review's student history, instead of the whole log. `{events, truncated,
 *  asOf}`; the same access as GET. */
export const POST = route<P>(async (req, { termId }) => {
  const body = await readBody(req);
  for (const k of Object.keys(body)) if (k !== "student") throw new HttpError(400, `Unexpected field "${k}".`);
  const user = await requireRole(req, "viewer");
  const term = await requireTermAccess(user, termId, { allowDeleted: user.role === "superadmin" });
  return json(await studentAudit(term.id, body.student));
});
