// Server only (round 9, the meeting's "super admins" item). Co-owners: up to CO_OWNERS_MAX super admins the App owner
// picks. They get the owner-only powers (Settings › System, the model key, the integrity check
// and its alert, the permanent delete, signing anyone but the owner out everywhere) except handing the app over, which
// stays the App owner's alone (firebaseAdmin.hasOwnerPowers / requireOwnerPowers). Plain super admins keep their powers.
//   - The flag lives on the person's own access row (`coOwner: true`) and is read with the role on every request
//     (firebaseAdmin.verifyUser), so a cleared flag takes effect on the person's next click.
//   - Only the App owner sets or clears it, with a fresh sign-in (at most 5 minutes old), POST /api/owner/co-owners.
//   - The person must be a super admin row sign-in honours (a .edu address, the row under its lower-case id) and not the
//     recipient of a pending ownership transfer (that row is frozen everywhere until the transfer ends).
//   - At most CO_OWNERS_MAX, counted inside the transaction: every super admin row is in its read set, so two marks at
//     the same moment can't both land.
//   - One chain entry (access.co_owner_added / access.co_owner_removed) and one Access log row (co_owner_added /
//     co_owner_removed), in the same transaction as the flag.
//   - Demoting or removing a co-owner happens on the Access page, is the owner's alone and clears the flag with the
//     role (store.changeAccess). An ownership transfer leaves the flags as they are; the new owner can change them.
import { FieldValue } from "firebase-admin/firestore";
import { actorOf } from "./audit-actor";
import { appendAudit } from "./audit-chain";
import { adminDb, forgetNoAccess, HttpError, type User } from "./firebaseAdmin";
import { pendingRecipientMessage, readOwnerIn, requireFreshSignIn } from "./owner";
import { CO_OWNERS_ALLOWED } from "./owner-text";
import { accessEmail, isEduEmail } from "./roles";

/** The most co-owners at once (owner-text.ts CO_OWNERS_ALLOWED says the same to the page). */
export const CO_OWNERS_MAX = CO_OWNERS_ALLOWED;
export const ONLY_OWNER_CHOOSES = "Only the App owner can choose co-owners.";
export const notSuperAdmin = (email: string) => `${email} isn't a super admin. Make them a Super admin on this page first, then a co-owner.`;
export const tooManyCoOwners = (max = CO_OWNERS_MAX) => `There can be at most ${max} co-owners. Clear one first.`;

export interface CoOwnerChange {
  email: string;
  coOwner: boolean;
  /** false: the row already said so (nothing written, no entry). */
  changed: boolean;
}

/** Mark a super admin as a co-owner, or clear it. The route has verified the caller; the checks are all here. */
export async function setCoOwner(user: User, body: Record<string, unknown>): Promise<CoOwnerChange> {
  if (!user.owner) throw new HttpError(403, ONLY_OWNER_CHOOSES);
  requireFreshSignIn(user.authTime);
  const email = accessEmail(body.email);
  if (!email) throw new HttpError(400, "Enter one exact email address, like name@andrew.cmu.edu.");
  if (typeof body.coOwner !== "boolean") throw new HttpError(400, "coOwner must be true or false.");
  const want = body.coOwner;
  const db = adminDb();
  // PR Q: this instance answers the flag from the row at once (others within AUTH_CACHE_MS), whether or not it moved
  forgetNoAccess(email);
  return db.runTransaction(async (tx): Promise<CoOwnerChange> => {
    // the owner record in this transaction's read set: a transfer started at the same moment makes one of the two retry
    const owner = await readOwnerIn(tx);
    if (owner?.email === email) throw new HttpError(400, "That address is the App owner; it has every power already.");
    if (owner?.pendingTo?.email === email) throw new HttpError(409, pendingRecipientMessage(email));
    const supers = await tx.get(db.collection("access").where("role", "==", "superadmin"));
    const row = supers.docs.find((d) => d.id === email);
    if (!row || !isEduEmail(email)) throw new HttpError(400, notSuperAdmin(email));
    const was = row.get("coOwner") === true;
    if (was === want) return { email, coOwner: want, changed: false };
    const others = supers.docs.filter((d) => d.id !== email && d.get("coOwner") === true && isEduEmail(d.id)).length;
    if (want && others >= CO_OWNERS_MAX) throw new HttpError(409, tooManyCoOwners());
    const now = FieldValue.serverTimestamp();
    await appendAudit(tx, actorOf(user), {
      type: want ? "access.co_owner_added" : "access.co_owner_removed",
      target: { email },
      details: { coOwners: others + (want ? 1 : 0) },
    });
    tx.set(row.ref, { coOwner: want, updatedBy: user.email, updatedAt: now }, { merge: true });
    tx.create(db.collection("access_log").doc(), {
      ts: now,
      actor: user.email,
      action: want ? "co_owner_added" : "co_owner_removed",
      email,
      role: "superadmin",
      previousRole: "superadmin",
      coOwner: want,
    });
    return { email, coOwner: want, changed: true };
  }).finally(() => forgetNoAccess(email));
}
