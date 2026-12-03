// Server only (round 6 §3.1). The chain's actor for a signed-in person, built from the User that verifyUser returns:
// email, uid, role, kind "user", and `owner: true` for the App owner (R6-21), `coOwner: true` for a co-owner (round 9),
// role "operator" with `operator: true` for the platform operator (round 10, F2: never named as a super admin).
// One helper so every write path spells
// the actor the same way (store, advisor-store, edits, archive, workspaces, ask-prefs, program-recipients and the routes).
import type { AuditActor } from "./audit-chain";
import type { User } from "./firebaseAdmin";

export const actorOf = (user: Pick<User, "email" | "uid" | "role" | "owner" | "coOwner" | "operator">): AuditActor => {
  const operator = user.operator === true && !user.owner;
  return {
    email: user.email,
    uid: user.uid,
    role: operator ? "operator" : user.role,
    kind: "user",
    ...(user.owner ? { owner: true } : {}),
    ...(user.coOwner && !user.owner ? { coOwner: true } : {}),
    ...(operator ? { operator: true } : {}),
  };
};
