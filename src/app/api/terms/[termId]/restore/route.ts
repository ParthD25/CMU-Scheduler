import { json, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { restoreTerm } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { termId: string };

/** Round 9: History › Deleted terms › [Restore]. Super admins (the App owner and co-owners are super admins too; anyone
 *  else 403) who are members of the term's workspace (404 otherwise, as the soft delete and the Deleted terms list;
 *  round 9 review). The term must exist with status "deleted" (allowDeleted; 409 for a live one or one whose permanent
 *  delete has started, 404 once purged). It goes back to the status it had before the delete (archived when that was
 *  never stored), with term.restored in the chain, a term_restored audit row and a live bump; its filed copies go back
 *  to their folders. Answers {term}. src/lib/store.ts restoreTerm does the work. */
export const POST = route<P>(async (req, { termId }) => {
  const user = await requireRole(req, "superadmin");
  await requireTermAccess(user, termId, { allowDeleted: true, edit: true });
  return json({ term: await restoreTerm(user, termId) });
});
