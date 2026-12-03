import { json, readBody, requireDownload, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { listAudit, postAudit } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { termId: string };

/** `{events, truncated}`. `?since=<ISO instant>`: the events of all three logs at or after it (the Review page's
 *  incremental fetch); `?after=<eventId>` (any log): the events strictly after that event. A super admin can read a
 *  deleted term's log. */
export const GET = route<P>(async (req, { termId }) => {
  const user = await requireRole(req, "viewer");
  const term = await requireTermAccess(user, termId, { allowDeleted: user.role === "superadmin" });
  const q = new URL(req.url).searchParams;
  return json(await listAudit(term.id, q.get("after"), q.get("since")));
});

/** Client-asserted export / copy_ids / acknowledge / mark_sent; allowed on final and archived terms. A file the browser
 *  built or copied IDs are an export: anyone who may read the term and download may record one (a read-only viewer
 *  included); acknowledge and mark_sent are workflow steps, so they need edit rights (round 5). */
export const POST = route<P>(async (req, { termId }) => {
  const body = await readBody(req);
  const exporting = body.action === "export" || body.action === "copy_ids";
  const user = await requireRole(req, exporting ? "viewer" : "editor");
  if (exporting) requireDownload(user);
  // round 6: a super admin may claim the audit .xlsx of a deleted term (History › Deleted terms builds it from the log
  // GET reads above), and nothing else on a deleted term
  const deletedAudit = body.action === "export" && body.file === "audit.xlsx" && user.role === "superadmin";
  const term = await requireTermAccess(user, termId, { allowDeleted: deletedAudit });
  return json({ event: await postAudit(user, term, body) }, 201);
});
