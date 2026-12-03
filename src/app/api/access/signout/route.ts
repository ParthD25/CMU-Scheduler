import { FieldValue } from "firebase-admin/firestore";
import { managesAdvisorsIn, SIGNOUT_ADMIN_ADVISORS_ONLY } from "@/lib/advisor-store";
import { actorOf } from "@/lib/audit-actor";
import { adminDb, hasOwnerPowers, HttpError, json, logError, readBody, requireRole, revokeSessionsByUid, route } from "@/lib/firebaseAdmin";
import { readOwner } from "@/lib/owner";
import { accessEmail } from "@/lib/roles";
import type { Role } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ROLES: readonly Role[] = ["superadmin", "admin", "editor", "viewer", "advisor"];
const BELOW_SUPER: readonly Role[] = ["admin", "editor", "viewer", "advisor"];

/**
 * Access › "Sign out everywhere" (round 6 §4.1: a lost laptop). Signs the person out of every browser at once: Firebase
 * revokes their refresh tokens, so every open tab's next request is refused (401) and they must sign in with Google
 * again. Their access is NOT changed: a fresh sign-in works as before.
 *   - The App owner may sign out anyone: a staff row, an advisor row, an address with no row, themselves, and the
 *     recipient of a pending transfer (the one change to that person the 48-hour window allows).
 *   - A co-owner (round 9) may sign out every row, super admins and other co-owners included, but not the App owner and
 *     not an address with no row (those stay the owner's).
 *   - A super admin may sign out rows below super admin (admin, editor, viewer, advisor); a super admin row, the owner
 *     and an address with no row are the owner's to sign out (403, plain words). The platform operator (round 10) as a
 *     co-owner (hasOwnerPowers).
 *   - Round 10 (A3): an admin may sign out an advisor row of a workspace they own or are an admin of (the rows the
 *     Advisors tab lists for them); any other row, or another workspace's advisor: 403. Editors and below: 403.
 * Records auth.sessions_revoked in the chain (revokeSessionsByUid) and an access_log row (sessions_revoked, reason
 * signed_out) for the Access page's log; both after the revoke, best effort, like every revoke (R6-10's one
 * exception): the person is signed out either way. Body {email}; answers {result: "revoked" | "no user" | "failed"}.
 */
export const POST = route(async (req) => {
  // round 10 (A3): admins too, for the advisors they manage (checked below, once the row is read)
  const user = await requireRole(req, "admin", "Only an admin or a super admin can sign someone out everywhere.");
  const body = await readBody(req);
  const email = accessEmail(body.email);
  if (!email) throw new HttpError(400, "Enter the person's full email address.");
  const row = (await adminDb().collection("access").doc(email).get()).data();
  const role = ROLES.includes(row?.role) ? (row!.role as Role) : null;
  if (user.role === "admin") {
    // round 10 (A3): an advisor row of a workspace this admin owns or is an admin of, nothing else (no owner read)
    const workspaceId = typeof row?.workspaceId === "string" ? row.workspaceId : "";
    if (role !== "advisor" || !(await managesAdvisorsIn(user, workspaceId))) throw new HttpError(403, SIGNOUT_ADMIN_ADVISORS_ONLY);
  } else if (!user.owner) {
    if (!role) {
      const owner = await readOwner();
      if (owner?.email === email) throw new HttpError(403, "Only the App owner can sign the App owner out everywhere.");
      throw new HttpError(403, `${email} isn't on the staff or advisor list, so only the App owner can sign them out everywhere.`);
    }
    // round 10 (A3): a co-owner or the platform operator (the owner powers), never a plain super admin, on a super admin row
    if (!hasOwnerPowers(user) && !BELOW_SUPER.includes(role)) throw new HttpError(403, "Only the App owner or a co-owner can sign a super admin out everywhere.");
  }
  const result = await revokeSessionsByUid(null, email, { reason: "sign_out_everywhere", by: user.email }, actorOf(user));
  const workspaceId = role === "advisor" && typeof row?.workspaceId === "string" ? row.workspaceId : ""; // its admins see it
  try {
    await adminDb()
      .collection("access_log")
      .doc()
      .create({
        ...(workspaceId ? { workspaceId } : {}),
        ts: FieldValue.serverTimestamp(),
        actor: user.email,
        action: "sessions_revoked",
        email,
        role,
        previousRole: role,
        reason: "signed_out",
        result,
      });
  } catch (err) {
    logError(err);
  }
  return json({ result });
});
