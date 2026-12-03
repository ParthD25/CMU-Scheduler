import { lastAdvisorRemoval, recordAdvisorExpiry, recordAdvisorSignIn } from "@/lib/advisor-store";
import { actorOf } from "@/lib/audit-actor";
import { advisorStatus } from "@/lib/advisors";
import { appendAuditNow, ChainError, SYSTEM_ACTOR, type AuditActor } from "@/lib/audit-chain";
import { serverIso } from "@/lib/clock";
import { logFailure } from "@/lib/failure-log";
import { json, logError, permissionsOfUser, recordDeniedSignin, route, verifyUser, type SignedIn, type SignedInAdvisor, type User } from "@/lib/firebaseAdmin";
import { isOperator, pinOperatorAtSignIn } from "@/lib/operator";
import { completeTransferIfDue, knownRecipient, ownerTransferOf, pendingDue, readOwner, tokenMatchesOwner, type OwnerDoc } from "@/lib/owner";
import { permissionsOf } from "@/lib/permissions";
import { currentRequest } from "@/lib/request-context";
import { isEduEmail, realDataApproved } from "@/lib/roles";
import { listStaffDirectory } from "@/lib/store";
import { readTourDone } from "@/lib/user-prefs";
import { assistantAskEnabled, listWorkspaces } from "@/lib/workspaces";
import type { Me, StaffPerson, Workspace } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";


/** The chain's sign-in entries (round 6 §3.1), on the FULL /api/me only: the first call of every sign-in. A session is
 *  logged once (the head remembers each uid's auth_time); denied sign-ins are capped and then only counted. The
 *  owner's address from a re-created account writes owner.identity_mismatch. A failed write is a 503 for a sign-in
 *  that would have access (fail closed, like every logged action); a denied sign-in's entry is best effort, since the
 *  answer is "no access" either way. */
async function recordSignIn(user: User): Promise<void> {
  if (user.role) {
    try {
      await appendAuditNow(actorOf(user), { type: "auth.sign_in", authTime: user.authTime ?? undefined, details: { role: user.role } });
    } catch (err) {
      // the owner's sign-in is the one logged action a missing signing key doesn't refuse: Settings › System is where
      // the owner learns that AUDIT_HMAC_KEYS is missing (§3.5), and they can't get there without signing in
      if (!(user.owner && err instanceof ChainError && err.status === 503)) throw err;
      logError(err);
    }
    return;
  }
  try {
    const actor: AuditActor = { ...SYSTEM_ACTOR, email: user.email, uid: user.uid, kind: "user" };
    if (user.ownerMismatch) await appendAuditNow(actor, { type: "owner.identity_mismatch", target: { email: user.email }, details: { uid: user.uid } });
    else {
      await appendAuditNow(actor, { type: "auth.sign_in_denied", details: { domain: user.email.split("@")[1] ?? "", reason: deniedReason(user) } });
    }
  } catch (err) {
    logError(err);
  }
}

/** Why a sign-in was denied, as a code (the chain's entry and the owner's Logs). */
const deniedReason = (user: User): string =>
  user.ownerMismatch ? "identity_mismatch" : user.transferredTo ? "ownership_transferred" : user.operatorMismatch ? "operator_mismatch" : user.advisorExpiredAt ? "access_ended" : "no_access";

/** Any valid token. role is "superadmin" | "admin" | "editor" | "viewer" | "advisor", or null without access (the denied sign-in
 *  is recorded here, the first call of every sign-in; other routes just answer 403); still 200. An advisor (brief 4)
 *  gets their grant and no workspaces or staff list; an advisor whose end date passed gets `advisorExpiredAt` so the
 *  browser can show the date, and their grant's one `advisor_expired` log entry is written here; a .edu address with no
 *  role whose advisor row was removed gets `advisorRemovedAt` (round 4b: "removed on <date>", not "hasn't been added").
 *  `?lite=1` (the browser's access check): token, role and the two sharing permissions (round 5: canEdit, canDownload,
 *  so a changed permission reaches an open tab at once), plus (round 6) `owner`, the pending transfer for the owner and
 *  the recipient, and the caller's IP for the watermark. The full call also sets the device cookie (§3.2) and reads the
 *  owner doc once for everyone (the recipient's banner; 1 read per sign-in); the lite call reads it only for the owner
 *  (already read) and a recipient this instance knows of.
 *  `?lite=1&changed=1` (2026-11-19, review of #142): the tab's listener saw its access row (or the owner doc) change.
 *  The row is read now, never answered from this instance's one-minute memory of it (firebaseAdmin storedAccess), so a
 *  narrowed permission reaches the open tab with this check on whichever instance takes it. 1 read. */
export const GET = route(async (req) => {
  const query = new URL(req.url).searchParams;
  const lite = query.get("lite") === "1";
  const user = await verifyUser(req, { rowChanged: lite && query.get("changed") === "1" });
  // round 10 (F2): the platform operator's uid is pinned at its first full sign-in (one transaction with the chain's
  // operator.pinned; operator.ts); until then the lite check, like every other route, answers "no access"
  const pinning = user.operatorUnpinned === true && !lite;
  if (pinning) await pinOperatorAtSignIn(user);
  if (!user.role) await recordDeniedSignin(user);
  // 2026-11-09: the owner's Logs, on the full call (the first of every sign-in): the reason code, and of the address only
  // its domain (failure-log.ts keptWho: someone without access may be a student or a stranger)
  if (!user.role && !lite && !pinning) logFailure("auth", { code: deniedReason(user), user });
  if (!lite) await recordSignIn(user);
  const advisor = user.role === "advisor" && user.advisor ? (user as SignedInAdvisor) : null;
  const staff = !!user.role && !advisor;
  if (advisor && !lite) await recordAdvisorSignIn(advisor);
  if (user.advisorExpiredAt && !lite) await recordAdvisorExpiry(user); // once per grant (access_log id from the date)
  const removedAt =
    !user.role && !user.advisorExpiredAt && !lite && user.emailVerified === true && isEduEmail(user.email) ? await lastAdvisorRemoval(user.email) : null;
  let ownerDoc: OwnerDoc | null = user.ownerDoc ?? null;
  if (user.role && !user.owner && (!lite || knownRecipient(user.uid))) {
    ownerDoc = await readOwner();
    // a server instance that hadn't read the owner doc before this request learns of a due transfer only now: the
    // recipient's (or anyone's) sign-in after the effective time completes it here, as verifyUser does on an instance
    // that knew (§2.3: completion on the owner's and the recipient's sign-in), and the recipient carries on as the owner
    if (pendingDue()) {
      const out = await completeTransferIfDue(actorOf(user));
      ownerDoc = out.kind === "completed" ? out.owner : await readOwner();
      if (out.kind === "completed" && out.owner.uid === user.uid && tokenMatchesOwner(user.claims ?? { uid: user.uid }, out.owner)) {
        user.role = "superadmin";
        user.owner = true;
        user.coOwner = false; // the owner now, not a co-owner (round 9)
        user.ownerGen = out.owner.gen;
        user.permissions = permissionsOf("superadmin", null);
      }
    }
  }
  // round 11: the walkthrough flag (user_prefs/{email}, 1 read) rides along with the staff reads, in parallel; a failed
  // flag read never blocks a sign-in (no tour is the safe answer). Advisors and the lite check pay nothing and get true.
  const [workspaces, directory, tourDone] =
    staff && !lite
      ? await Promise.all([listWorkspaces(user as SignedIn), listStaffDirectory(ownerDoc), readTourDone(user.email).catch(() => true)])
      : [[] as Workspace[], [] as StaffPerson[], true];
  const ctx = currentRequest();
  const me: Me = {
    email: user.email,
    role: user.role,
    realDataApproved: realDataApproved(),
    workspaces,
    // round 10 review: the operator owns no workspace and its list is everyone's, so it has none of its own here (its
    // tab acts in the workspace of the term it has open), never the first of everyone's
    currentWorkspaceId: isOperator(user) ? null : (workspaces.find((w) => w.role === "owner")?.id ?? workspaces[0]?.id ?? null),
    // Anthropic can be asked (a usable key, Settings › Model key else the server's, and not every key skipped by the
    // breaker; 1 read per 30 s per instance for the key, 1 more for system/ask_health), on the full call only; the lite
    // check is the access check (its cost stays 1 read for staff) and answers false here, which the tab ignores
    assistantAskEnabled: !!user.role && !lite && (await assistantAskEnabled()),
    staff: directory,
    advisor: advisor
      ? {
          programs: advisor.advisor.programs,
          expiresAt: advisor.advisor.expiresAt,
          expiresInDays: advisorStatus(advisor.advisor).expiresInDays,
          note: advisor.advisor.note,
          newestTermOnly: advisor.advisor.newestTermOnly,
          autoPublished: advisor.advisor.autoPublished === true, // round 10 (A6): the open tab's scope check compares it
        }
      : null,
    advisorExpiredAt: user.advisorExpiredAt,
    advisorRemovedAt: removedAt,
    ...permissionsOfUser(user),
    owner: !!user.owner,
    // round 9: a co-owner (the owner-only powers except handing the app over), on the full and the lite check alike,
    // from the same access row as the role: a flag the owner clears reaches the open tab with the next lite check
    coOwner: !!user.role && !user.owner && user.coOwner === true,
    // round 10 (F2): the platform operator (a super admin of every workspace with the owner powers, never the App owner),
    // on the full and the lite check alike
    operator: !!user.role && !user.owner && user.operator === true,
    ownerTransfer: user.role ? ownerTransferOf(ownerDoc, { uid: user.uid, email: user.email, owner: user.owner }) : null,
    clientIp: ctx?.ip ?? null,
    tourDone,
    serverNow: serverIso(),
    accessCode: user.transferredTo ? "ownership_transferred" : user.ownerMismatch ? "owner_mismatch" : user.operatorMismatch ? "operator_mismatch" : null,
    ownershipMovedTo: user.transferredTo ? { email: user.transferredTo.email, effectiveAt: new Date(user.transferredTo.effectiveAt).toISOString() } : null,
  };
  const res = json(me);
  if (ctx?.setCookie) res.headers.append("set-cookie", ctx.setCookie);
  return res;
});
