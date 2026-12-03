import { json, readBody, requireOwnerPowers, route } from "@/lib/firebaseAdmin";
import { requireFreshSignIn } from "@/lib/owner";
import { purgeTermChunk } from "@/lib/purge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { termId: string };

/**
 * History › Deleted terms › [Delete permanently] (round 6 §4.1): the App owner or (round 9) a co-owner, a sign-in at most 5 minutes old
 * (401 reauth_required), body {confirmName} equal to the term's name. The term must exist with status "deleted" (409
 * otherwise; 400 for a name that doesn't match). Each call deletes at most 400 records in one transaction with its
 * chain entry and answers {done, deleted, remaining, total, note}; the browser calls again until done. The final call
 * deletes the term doc, writes purges/{termId} and term.purged. Archived files, the email log and the chain stay.
 */
export const POST = route<P>(async (req, { termId }) => {
  const user = await requireOwnerPowers(req);
  requireFreshSignIn(user.authTime);
  const body = await readBody(req);
  return json(await purgeTermChunk(user, termId, body.confirmName));
});
