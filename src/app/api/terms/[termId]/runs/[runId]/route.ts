import { MARK_FINAL_ADMIN_ONLY, MARK_FINAL_NOT_MANAGED, publishesToAdvisors } from "@/lib/advisor-publish";
import { managesAdvisorsIn } from "@/lib/advisor-store";
import { HttpError, json, readBody, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { hasRole } from "@/lib/roles";
import { getRun, patchRun } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { termId: string; runId: string };

export const GET = route<P>(async (req, { termId, runId }) => {
  const user = await requireRole(req, "viewer");
  const term = await requireTermAccess(user, termId);
  return json({ run: await getRun(term.id, runId) });
});

/** Label and/or mark final. `{ status: "draft" }` undoes Mark final: admin or super admin only. Round 10 (A5): marking
 *  final is too (it shows the term to advisors with autoPublished), and (integration) only in a workspace the admin
 *  manages; a label alone stays an editor's. */
export const PATCH = route<P>(async (req, { termId, runId }) => {
  const user = await requireRole(req, "editor");
  const body = await readBody(req);
  if (body.status === "draft") {
    const admin = await requireRole(req, "admin");
    const term = await requireTermAccess(admin, termId, { edit: true }); // a final term is not writable: undo is the way back in
    // round 10 review: undo hides the term from its autoPublished advisors, so it needs the same workspace rule as Mark final
    if (!(await managesAdvisorsIn(admin, term.workspaceId))) throw new HttpError(403, MARK_FINAL_NOT_MANAGED);
    return json({ run: await patchRun(admin, term.id, runId, body) });
  }
  const term = await requireTermAccess(user, termId, { forWrite: true });
  // round 10 review: the gates guard showing the term to advisors, so they apply only where a final publishes; a past
  // year's (or test/demo) term never does, and Upload's "Store as final" baseline there stays an editor's
  const publishing = body.status !== undefined && publishesToAdvisors(term);
  if (publishing && !hasRole(user.role, "admin")) throw new HttpError(403, MARK_FINAL_ADMIN_ONLY);
  // round 10 (integration): an admin marks final only where they manage the advisors (owner or admin of the workspace;
  // a super admin everywhere), the same rule as the Advisors tab's queue and the approval on a FINAL term
  if (publishing && !(await managesAdvisorsIn(user, term.workspaceId))) throw new HttpError(403, MARK_FINAL_NOT_MANAGED);
  return json({ run: await patchRun(user, term.id, runId, body) });
});
