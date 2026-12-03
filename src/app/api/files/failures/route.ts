import { HttpError, json, requireRole, route } from "@/lib/firebaseAdmin";
import { dismissTermFilingGaps, TERM_GAPS_NONE, termGapsWorkspaceOf } from "@/lib/archive";
import { assertCurrentMember } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 2026-11-14: `DELETE ?termId=` dismisses every filing gap of one term, with its overdue "filing pending" records
 * ("Dismiss all for this term" on the Files page; archive.ts dismissTermFilingGaps). Guarded exactly like one gap's
 * dismissal (failures/[id]): a staff account with edit rights that is a current member of the gaps' own workspace,
 * checked on the membership row itself; a term with no gaps on record, or one of a workspace the caller is not in, is
 * 404. One chain entry (workspace.file_gaps_dismissed) in the same transaction as the deletes.
 */
export const DELETE = route(async (req) => {
  const user = await requireRole(req, "editor");
  const termId = new URL(req.url).searchParams.get("termId") ?? "";
  const workspaceId = await termGapsWorkspaceOf(termId);
  if (!workspaceId) throw new HttpError(404, TERM_GAPS_NONE);
  await assertCurrentMember(user, workspaceId);
  return json(await dismissTermFilingGaps(user, workspaceId, termId));
});
