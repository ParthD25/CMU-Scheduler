// Round 10 (stream A): marking a run final publishes the term to program advisors. Pure words and rules shared by the
// Export page, the run route and node:test (no Firebase here).
//   A5: only an admin (or a super admin, or the platform operator) marks a run final: from then on advisors whose grant
//       has `autoPublished` see the term, so it is the admins' decision, like Undo final already was.
//   A9: on a FINAL term advisors send change requests and an admin approves them on the Advisors tab, each a new version
//       of the FINAL run (it stays final); a filed FINAL copy made before that is out of date.

/** The run route's refusal for an editor who asks to mark a run final (A5). */
export const MARK_FINAL_ADMIN_ONLY = "Only an admin marks a run final: it also shows the term to the advisors who see every final term.";
/** The Export page's line under the disabled Mark final button for an editor (A5). */
export const MARK_FINAL_BY_ADMIN = "An admin marks the run final.";
/** The advisor page's line over a FINAL schedule (A9). */
export const FINAL_TERM_HELP =
  "This is the final schedule. To change it, click a cell to send a change request; an admin approves it, and the final schedule is updated.";
/** A filed FINAL copy made before an approved request changed the FINAL run (A9): the advisor view and Files. */
export const FILE_OUT_OF_DATE = "Out of date: the final schedule changed after this copy";

/** A filed copy of the FINAL run made from an older version of it than its current head (A9); a copy filed before round
 *  10 (no versionId) is never called out of date. `finalRun` is the term's FINAL run when it is also the head (the Files
 *  page knows the head run's version only). */
export function outOfDateCopy(file: { runId?: string | null; versionId?: string | null }, finalRun: { id: string; headVersionId: string } | null): boolean {
  return !!finalRun && !!file.versionId && file.runId === finalRun.id && file.versionId !== finalRun.headVersionId;
}

/** Round 10 (integration): the run route's refusal for an admin who asks to mark a run final in a workspace they only
 *  edit in: who marks final is who manages the workspace's advisors (A2), so it matches the Advisors tab. */
export const MARK_FINAL_NOT_MANAGED =
  "Only an owner or admin of this term's workspace (or a super admin) marks a run final or undoes it: that shows or hides the term for its advisors.";

/** Round 10 (integration): does this person manage the advisors of `workspaceId`: a super admin (and the platform
 *  operator) everywhere, an admin only where they own the workspace or are an admin of it (A2). The browser's copy of
 *  advisor-store.managesAdvisorsIn, from the workspaces /api/me lists, so the Dashboard and the Export page offer what
 *  the server allows: the Advisors tab's queue and Mark final, else the dashboard card. */
export function managesWorkspace(
  role: string | null | undefined,
  workspaces: readonly { id: string; role: string }[],
  workspaceId: string | null | undefined,
): boolean {
  if (role === "superadmin") return true;
  if (role !== "admin" || !workspaceId) return false;
  const mine = workspaces.find((w) => w.id === workspaceId)?.role;
  return mine === "owner" || mine === "admin";
}

/** Round 10 (integration): a term that a run marked final publishes to advisors who see every final term (the browser's
 *  copy of advisors.isPublished's mode and past checks): real or anonymized data (an unset mode is real), not a past
 *  year. Only then do the Mark final gates (admin, managed workspace) apply. */
export const publishesToAdvisors = (term: { dataMode?: string | null; past?: boolean | null }): boolean => {
  const mode = term.dataMode ?? "real";
  return (mode === "real" || mode === "anonymized") && term.past !== true;
};
