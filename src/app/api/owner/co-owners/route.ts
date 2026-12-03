import { setCoOwner } from "@/lib/co-owners";
import { assertOwner, json, readBody, route, verifyUser } from "@/lib/firebaseAdmin";
import { listAccess } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Round 9: Access › Co-owner. `{email, coOwner: true | false}` marks a super admin as a co-owner (at most 2) or clears
 *  it. The App owner only (a co-owner or plain super admin 403), with a sign-in at most 5 minutes old (401
 *  reauth_required). One chain entry and one Access log row with the flag; answers the Access list as it now stands.
 *  src/lib/co-owners.ts does the work. */
export const POST = route(async (req) => {
  const user = assertOwner(await verifyUser(req));
  await setCoOwner(user, await readBody(req));
  return json(await listAccess());
});
