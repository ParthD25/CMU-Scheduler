import { HttpError, json, requireRole, route } from "@/lib/firebaseAdmin";
import { archiveGapWorkspaceOf, dismissArchiveFailure, GAP_GONE } from "@/lib/archive";
import { assertCurrentMember } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string };

/**
 * 2026-11-05 (Set B QA): dismiss a filing gap (archive_failures/{id}) or an overdue "filing pending" record
 * (archive_pending/{id}) that will never be re-filed: a program dropped from the term, a deleted term's run. Guarded like
 * the other Files writes (DELETE /api/files/{id}): a staff account with edit rights (editor or above; a viewer is read
 * only) that is a current member of the record's own workspace, checked on the membership row itself (SEC-003), never
 * the 30 s list memo; a record of a workspace the caller is not in, or none at all, is 404, as everywhere. The platform
 * operator, an admin of every workspace, passes the membership check as it does on every Files route (its write scope
 * is unchanged: this is the same rule the file delete follows). The dismissal is on the chain
 * (workspace.file_gap_dismissed) in the same transaction as the delete. 2026-11-19 (review of #146): a pending record
 * still inside its deadline is a filing in progress, not a gap: 409 "This file is still being filed." and it stays.
 */
export const DELETE = route<P>(async (req, { id }) => {
  const user = await requireRole(req, "editor");
  const workspaceId = await archiveGapWorkspaceOf(id);
  if (!workspaceId) throw new HttpError(404, GAP_GONE);
  await assertCurrentMember(user, workspaceId);
  return json(await dismissArchiveFailure(user, workspaceId, id));
});
