// Server only (round 6 §2). The App owner: one server-only document, system/owner, that can be handed over.
//   - Identity: the caller is the owner only when the token's uid AND email AND Google sub match the doc, the email
//     is verified and the provider is google.com. The owner has no access/{email} row; verifyUser reads this doc only
//     when there is no qualifying row (staff and advisors pay nothing; the owner pays 1 read, never cached).
//   - Bootstrap (empty system only): BOOTSTRAP_OWNER_EMAIL is read in exactly one place, claimBootstrapOwner, and
//     only while neither system/owner nor the system/bootstrap tombstone exists. After the claim the env is ignored.
//   - Transfer (decision D2): initiate (fresh sign-in, recipient eligible per D1) → a 48-hour cancel window (round 9;
//     was 24) → completes
//     automatically, lazily and idempotently, on the next server request by anyone once server time passes
//     `effectiveAt`. Authority is decided from `effectiveAt`, never from when the completion transaction ran.
//   - Never zero owners: nothing here (or anywhere) deletes system/owner; it is only replaced by a transaction that
//     writes a complete new owner. The break-glass script (scripts/owner-reset.mjs) is the recovery path.
//   - The visible Access log (round 6.1 fix 4): initiate, a cancel (the owner's or the system's) and the completion
//     each write one access_log row in the transfer's own transaction (who, when, to whom; never a uid or a token),
//     next to their hidden chain entries, so the Access page shows the hand-over too.
// This is the ONLY file that writes system/owner (a guard test checks it, §2.9).
import { Timestamp, type DocumentReference, type DocumentSnapshot, type Transaction } from "firebase-admin/firestore";
import { randomBytes } from "node:crypto";
import { appendAudit, appendAuditNow, SYSTEM_ACTOR, type AuditActor } from "./audit-chain";
import { serverNow, serverTimestamp } from "./clock";
import { adminDb, adminAuthLookup, forgetNoAccess, HttpError, revokeSessionsByUid, type User } from "./firebaseAdmin";
import { accessEmail, isEduEmail, isStaffRole } from "./roles";
import { TRANSFER_WINDOW_HOURS } from "./owner-text";
import { whenWithYear } from "./time-text";
import type { Role } from "./types";

export const OWNER_DOC = "system/owner";
export const BOOTSTRAP_DOC = "system/bootstrap";
export const TRANSFER_DOC = "system/owner_transfer";
/** Round 9: 48 hours (owner-text.ts TRANSFER_WINDOW_HOURS). Only a new initiate reads it: a pending transfer completes
 *  at the effectiveAt it stored, so one started under the 24-hour window keeps its time. */
export const TRANSFER_WINDOW_MS = TRANSFER_WINDOW_HOURS * 60 * 60 * 1000;
export const FRESH_SIGN_IN_S = 300;
export const AUTH_TIME_SKEW_S = 30;
export const ET = "America/New_York";

export const OWNER_ONLY = "Only the App owner can do this.";
/** Round 9: the routes the App owner shares with co-owners (firebaseAdmin.requireOwnerPowers). */
export const OWNER_POWERS_ONLY = "Only the App owner or a co-owner can do this.";
export const REAUTH_REQUIRED = "Confirm it's you: sign in again to continue.";
export const TRANSFER_PENDING = "A transfer is already pending. Cancel it first.";
export const PLAIN_ADDRESS = "Use the plain address (no + part).";
export const NOT_ELIGIBLE_DOMAIN = "The recipient must have a .edu Google account.";
export const NOT_ELIGIBLE_ROLE = "The recipient must be a current Admin or Super admin on the Access page.";
export const NOT_ELIGIBLE_SIGNIN = "The recipient must have signed in to this app before.";
export const NOT_ELIGIBLE_ACCOUNT = "The recipient must have a verified Google account.";
export const IDENTITY_MISMATCH =
  "This Google account was re-created, so it no longer holds app ownership. See the recovery steps in the handoff guide.";
export const pendingRecipientMessage = (email: string) => `${email} is receiving app ownership. Cancel the transfer first.`;
export const tooLateMessage = (effectiveAtMs: number) => `Too late: ownership moved at ${formatEt(effectiveAtMs)}.`;
export const transferredMessage = (to: string, effectiveAtMs: number) =>
  `You're no longer the App owner. Ownership moved to ${to} on ${formatEt(effectiveAtMs)}.`;

/** "Oct 22, 2026, 9:40 PM ET" (round 9, QA U19: time-text.ts holds the one format). */
export function formatEt(ms: number): string {
  return whenWithYear(ms);
}

// ---------- documents ----------
export interface OwnerDoc {
  email: string;
  uid: string;
  googleSub: string;
  since: Timestamp;
  gen: number;
  transferId: string | null;
  previous: { email: string; uid: string } | null;
  /** While a transfer is pending: when it takes effect and who receives it (so one read answers everything). */
  pendingEffectiveAt: Timestamp | null;
  pendingTo: { email: string; uid: string } | null;
}

export type TransferStatus = "pending" | "completed" | "cancelled";
export interface TransferDoc {
  id: string;
  status: TransferStatus;
  from: { email: string; uid: string };
  to: { email: string; uid: string };
  ownerGen: number;
  alsoRemove: string[];
  initiatedAt: Timestamp;
  effectiveAt: Timestamp;
  completedAt: Timestamp | null;
  cancelledAt: Timestamp | null;
  cancelledBy: string | null;
}

const ownerRef = () => adminDb().doc(OWNER_DOC) as DocumentReference;
const bootstrapRef = () => adminDb().doc(BOOTSTRAP_DOC) as DocumentReference;
const transferRef = () => adminDb().doc(TRANSFER_DOC) as DocumentReference;
const accessRef = (email: string) => adminDb().collection("access").doc(email);

const str = (v: unknown) => (typeof v === "string" ? v : "");
const pair = (v: unknown): { email: string; uid: string } | null =>
  v && typeof v === "object" && typeof (v as { email?: unknown }).email === "string" && typeof (v as { uid?: unknown }).uid === "string"
    ? { email: (v as { email: string }).email, uid: (v as { uid: string }).uid }
    : null;
const ts = (v: unknown): Timestamp | null => (v instanceof Timestamp ? v : null);

export function parseOwnerDoc(snap: DocumentSnapshot): OwnerDoc | null {
  if (!snap.exists) return null;
  const d = snap.data() as Record<string, unknown>;
  const since = ts(d.since);
  if (!d.email || !d.uid || !since) return null;
  return {
    email: str(d.email),
    uid: str(d.uid),
    googleSub: str(d.googleSub),
    since,
    gen: typeof d.gen === "number" ? d.gen : 0,
    transferId: typeof d.transferId === "string" ? d.transferId : null,
    previous: pair(d.previous),
    pendingEffectiveAt: ts(d.pendingEffectiveAt),
    pendingTo: pair(d.pendingTo),
  };
}

export function parseTransferDoc(snap: DocumentSnapshot): TransferDoc | null {
  if (!snap.exists) return null;
  const d = snap.data() as Record<string, unknown>;
  const from = pair(d.from);
  const to = pair(d.to);
  const initiatedAt = ts(d.initiatedAt);
  const effectiveAt = ts(d.effectiveAt);
  if (!from || !to || !initiatedAt || !effectiveAt) return null;
  const status = d.status === "pending" || d.status === "completed" || d.status === "cancelled" ? d.status : "cancelled";
  return {
    id: str(d.id),
    status,
    from,
    to,
    ownerGen: typeof d.ownerGen === "number" ? d.ownerGen : 0,
    alsoRemove: Array.isArray(d.alsoRemove) ? d.alsoRemove.filter((x): x is string => typeof x === "string") : [],
    initiatedAt,
    effectiveAt,
    completedAt: ts(d.completedAt),
    cancelledAt: ts(d.cancelledAt),
    cancelledBy: typeof d.cancelledBy === "string" ? d.cancelledBy : null,
  };
}

// ---------- the token ----------
/** The claims verifyUser decodes (the Admin SDK's DecodedIdToken, narrowed to what the owner check reads). */
export interface OwnerClaims {
  uid: string;
  email?: string;
  email_verified?: boolean;
  auth_time?: number;
  firebase?: { sign_in_provider?: string; identities?: Record<string, unknown> };
}

export const googleSubOf = (claims: OwnerClaims): string | null => {
  const ids = claims.firebase?.identities?.["google.com"];
  return Array.isArray(ids) && typeof ids[0] === "string" ? ids[0] : null;
};

export const isVerifiedGoogle = (claims: OwnerClaims): boolean =>
  claims.email_verified === true && claims.firebase?.sign_in_provider === "google.com";

/** uid AND email AND Google sub all match, verified, Google provider (§2.1). */
export function tokenMatchesOwner(claims: OwnerClaims, owner: OwnerDoc): boolean {
  if (!isVerifiedGoogle(claims)) return false;
  const email = (claims.email ?? "").toLowerCase();
  const sub = googleSubOf(claims);
  return claims.uid === owner.uid && email === owner.email && sub !== null && sub === owner.googleSub;
}

/** Fresh sign-in (§2.3): the token's auth_time at most `maxAgeS` old by server time, 30 s of skew allowed either way;
 *  a future auth_time beyond the skew is refused like a stale one. Throws 401 `reauth_required`. */
export function requireFreshSignIn(authTime: number | null | undefined, maxAgeS = FRESH_SIGN_IN_S, now = serverNow()): void {
  const nowS = now / 1000;
  const ok = typeof authTime === "number" && Number.isFinite(authTime) && authTime <= nowS + AUTH_TIME_SKEW_S && nowS - authTime <= maxAgeS + AUTH_TIME_SKEW_S;
  if (!ok) throw new HttpError(401, REAUTH_REQUIRED, "reauth_required");
}

// ---------- eligibility (decision D1, server-side) ----------
/** After trimming and lower-casing: the LAST label of the domain is exactly `edu`; no plus-alias. */
export const OWNER_EMAIL_RE = /^[a-z0-9._-]+@([a-z0-9-]+\.)*[a-z0-9-]+\.edu$/;

export const foldEmail = (v: unknown): string => (typeof v === "string" ? v.trim().toLowerCase() : "");

/** The reason an address can't receive ownership, by its spelling alone, or null. */
export function recipientAddressProblem(folded: string): string | null {
  if (!folded || folded.length > 254) return "Enter the recipient's full email address.";
  const local = folded.split("@")[0] ?? "";
  if (local.includes("+")) return PLAIN_ADDRESS;
  if (!OWNER_EMAIL_RE.test(folded)) return NOT_ELIGIBLE_DOMAIN;
  return null;
}

export interface AuthUserLookup {
  uid: string;
  email?: string;
  emailVerified?: boolean;
  providerData?: readonly { providerId: string }[];
  metadata?: { lastSignInTime?: string | null };
}

/** The Auth side of D1: a verified Google account that has signed in before. The reason, or null. */
export function authUserProblem(user: AuthUserLookup | null): string | null {
  if (!user) return NOT_ELIGIBLE_SIGNIN;
  if (user.emailVerified !== true || !(user.providerData ?? []).some((p) => p.providerId === "google.com")) return NOT_ELIGIBLE_ACCOUNT;
  if (!user.metadata?.lastSignInTime) return NOT_ELIGIBLE_SIGNIN;
  return null;
}

/** The row side of D1: a current staff row with role admin or superadmin. */
export const rowProblem = (row: Record<string, unknown> | undefined): string | null =>
  row && (row.role === "admin" || row.role === "superadmin") ? null : NOT_ELIGIBLE_ROLE;

async function lookupAuthUser(email: string): Promise<AuthUserLookup | null> {
  try {
    return (await adminAuthLookup().getUserByEmail(email)) as AuthUserLookup;
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code === "auth/user-not-found") return null;
    throw err;
  }
}

/** Eligibility checked outside the transaction (Auth) and again inside it (the row). Returns the Auth uid. */
export async function checkRecipient(folded: string, ownerEmail: string): Promise<{ uid: string }> {
  const bad = recipientAddressProblem(folded);
  if (bad) throw new HttpError(400, bad);
  if (folded === ownerEmail) throw new HttpError(400, "You already own the app.");
  const authUser = await lookupAuthUser(folded);
  const authBad = authUserProblem(authUser);
  if (authBad) throw new HttpError(400, authBad);
  if ((authUser!.email ?? "").toLowerCase() !== folded) throw new HttpError(400, NOT_ELIGIBLE_ACCOUNT);
  return { uid: authUser!.uid };
}

// ---------- the per-instance memo of a pending transfer (0 reads for staff while nothing is due) ----------
interface PendingMemo {
  id: string;
  effectiveAt: number;
  fromUid: string;
  toUid: string;
}
let pendingMemo: PendingMemo | null | undefined; // undefined: this instance hasn't read system/owner yet

export const rememberPending = (owner: OwnerDoc | null): void => {
  pendingMemo =
    owner?.pendingEffectiveAt && owner.pendingTo && owner.transferId
      ? { id: owner.transferId, effectiveAt: owner.pendingEffectiveAt.toMillis(), fromUid: owner.uid, toUid: owner.pendingTo.uid }
      : null;
};
export const forgetPending = (): void => {
  pendingMemo = undefined;
};
/** A pending transfer this instance knows of whose effective time has passed: the next request runs the completion. */
export const pendingDue = (now = serverNow()): boolean => !!pendingMemo && now >= pendingMemo.effectiveAt;
/** The caller is the recipient of a pending transfer this instance knows of (the lite /api/me then reads the doc). */
export const knownRecipient = (uid: string): boolean => !!pendingMemo && pendingMemo.toUid === uid;

// ---------- reading the owner for a request ----------
export type OwnerCheck =
  | { kind: "owner"; owner: OwnerDoc }
  | { kind: "mismatch"; owner: OwnerDoc }
  | { kind: "transferred"; owner: OwnerDoc }
  | { kind: "none"; owner: OwnerDoc | null };

/** Read system/owner (1 read, never cached), complete a due transfer first, claim the bootstrap on an empty system,
 *  and say what the token is to the owner doc. For callers with no qualifying access row only. */
export async function checkOwner(claims: OwnerClaims): Promise<OwnerCheck> {
  let owner = parseOwnerDoc(await ownerRef().get());
  rememberPending(owner);
  const email = (claims.email ?? "").toLowerCase();
  if (owner?.pendingEffectiveAt && serverNow() >= owner.pendingEffectiveAt.toMillis()) {
    // the chain's transfer_completed entry names who triggered it (the old owner, the recipient or an outsider)
    await completeTransferIfDue({ email, uid: claims.uid, role: null, kind: "user" });
    owner = parseOwnerDoc(await ownerRef().get());
    rememberPending(owner);
  }
  if (!owner) {
    const claimed = await claimBootstrapOwner(claims);
    if (claimed) return { kind: "owner", owner: claimed };
    return { kind: "none", owner: null };
  }
  if (tokenMatchesOwner(claims, owner)) return { kind: "owner", owner };
  if (owner.previous && owner.previous.uid === claims.uid) return { kind: "transferred", owner };
  if (email && email === owner.email && isVerifiedGoogle(claims)) return { kind: "mismatch", owner };
  return { kind: "none", owner };
}

/** The current owner doc (1 read) for routes that need its fields (Access page line, Settings). */
export async function readOwner(): Promise<OwnerDoc | null> {
  const owner = parseOwnerDoc(await ownerRef().get());
  rememberPending(owner);
  return owner;
}

/** The owner doc read INSIDE a transaction (1 read; round 6.1 fix 1). A change that must not happen while a transfer
 *  is pending (removing or changing the recipient's row, store.changeAccess) reads it here, so the owner doc is in
 *  that transaction's read set: a transfer initiated at the same moment writes system/owner, which makes the
 *  change's commit fail and its callback re-run against the pending transfer (Firestore's optimistic concurrency;
 *  the in-memory test store does the same). A copy read outside the transaction could be stale by the commit. */
export async function readOwnerIn(tx: Pick<Transaction, "get">): Promise<OwnerDoc | null> {
  const owner = parseOwnerDoc(await tx.get(ownerRef()));
  rememberPending(owner);
  return owner;
}

/** Round 9 review: the rows a pending transfer deletes when it completes (the recipient's and its alsoRemove list),
 *  read INSIDE the caller's transaction (1 read, only while one is pending), so the last-super-admin guard
 *  (store.changeAccess) doesn't count a row that is about to go. `owner` is the copy that transaction read. */
export async function rowsLeavingIn(tx: Pick<Transaction, "get">, owner: OwnerDoc | null): Promise<Set<string>> {
  if (!owner?.pendingTo) return new Set();
  const leaving = new Set([owner.pendingTo.email]);
  const transfer = parseTransferDoc(await tx.get(transferRef()));
  if (transfer?.status === "pending" && transfer.id === owner.transferId) for (const e of transfer.alsoRemove) leaving.add(e);
  return leaving;
}

/** Round 9 review: a transfer whose completion would leave no super admin row (the App owner doesn't count): every
 *  super admin besides the recipient is on its list to remove. */
export const alsoRemoveLastSuper = (email: string) =>
  `${email} is the last super admin besides the recipient, whose row goes when the transfer completes. Make someone else a Super admin first, or take ${email} off the list.`;

// ---------- bootstrap (§2.2) ----------
/** The one place BOOTSTRAP_OWNER_EMAIL is read. Claims ownership only while neither system/owner nor the
 *  system/bootstrap tombstone exists (both checked in the transaction), for the verified Google account whose email
 *  equals the env value. Afterwards the env is ignored forever. */
export async function claimBootstrapOwner(claims: OwnerClaims): Promise<OwnerDoc | null> {
  const wanted = foldEmail(process.env.BOOTSTRAP_OWNER_EMAIL);
  const email = (claims.email ?? "").toLowerCase();
  if (!wanted || !email || email !== wanted || !isVerifiedGoogle(claims)) return null;
  const sub = googleSubOf(claims);
  if (!sub) return null;
  const db = adminDb();
  return db.runTransaction(async (tx) => {
    const [o, b] = await tx.getAll(ownerRef(), bootstrapRef());
    if (o.exists || b.exists) return null;
    const actor: AuditActor = { email, uid: claims.uid, role: "superadmin", kind: "user", owner: true };
    await appendAudit(tx, actor, { type: "owner.bootstrapped", target: { email }, details: { uid: claims.uid } });
    const now = serverTimestamp();
    const doc: OwnerDoc = { email, uid: claims.uid, googleSub: sub, since: now, gen: 1, transferId: null, previous: null, pendingEffectiveAt: null, pendingTo: null };
    tx.create(ownerRef(), doc);
    tx.create(bootstrapRef(), { claimedAt: now, by: { email, uid: claims.uid } });
    return doc;
  });
}

/** Settings › System: the env is still set although the bootstrap is closed (a handoff-checklist item). */
export const bootstrapEnvStillSet = (): boolean => !!foldEmail(process.env.BOOTSTRAP_OWNER_EMAIL);

// ---------- transfer: initiate ----------
export interface TransferInitiateBody {
  toEmail: unknown;
  toEmailConfirm: unknown;
  alsoRemove?: unknown;
}

const actorOf = (user: User): AuditActor => ({ email: user.email, uid: user.uid, role: user.role, kind: "user", ...(user.owner ? { owner: true } : {}) });

type TransferLogAction = "ownership_transfer_started" | "ownership_transfer_cancelled" | "ownership_transfer_completed";

/** Round 6.1 fix 4: the Access page's row for a transfer step, created in the SAME transaction as the step (one
 *  write, all or nothing with it). It carries who (the owner's address, or "system" for the lazy completion and a
 *  system cancel), when (server time, the same clock as the transfer record), the recipient as the person, and the
 *  transfer's from, to, effective time, who cancelled it and its id. Never a uid, a token or anything else. The
 *  refused-too-late cancel writes no row: the completion's row covers it. */
function stageTransferLog(tx: Pick<Transaction, "create">, actor: string, action: TransferLogAction, t: TransferDoc, extra: { cancelledBy?: string } = {}): void {
  tx.create(adminDb().collection("access_log").doc(), {
    ts: serverTimestamp(),
    actor,
    action,
    email: t.to.email,
    role: null,
    previousRole: null,
    transfer: { from: t.from.email, to: t.to.email, effectiveAt: t.effectiveAt.toDate().toISOString(), transferId: t.id, ...extra },
  });
}

export async function initiateTransfer(user: User, body: TransferInitiateBody): Promise<TransferDoc> {
  if (!user.owner) throw new HttpError(403, OWNER_ONLY);
  requireFreshSignIn(user.authTime);
  const to = foldEmail(body.toEmail);
  if (to !== foldEmail(body.toEmailConfirm)) throw new HttpError(400, "The two addresses don't match. Type the recipient's address twice.");
  const { uid: toUid } = await checkRecipient(to, user.email);
  const alsoRemove = Array.isArray(body.alsoRemove) ? body.alsoRemove.map((e) => accessEmail(e) ?? "") : [];
  if (alsoRemove.some((e) => !e)) throw new HttpError(400, "Each address to remove must be one exact email address.");
  if (alsoRemove.includes(to)) throw new HttpError(400, "The recipient can't be on the list to remove.");
  if (alsoRemove.length > 20) throw new HttpError(400, "At most 20 addresses can be removed with the transfer.");
  const db = adminDb();
  const id = randomBytes(16).toString("hex");
  const transfer = await db.runTransaction(async (tx) => {
    const [o, t, row, ...rows] = await tx.getAll(ownerRef(), transferRef(), accessRef(to), ...alsoRemove.map(accessRef));
    const owner = parseOwnerDoc(o);
    const existing = parseTransferDoc(t);
    // a pending transfer first: two tabs initiating at once both moved the gen, and the loser is told the plain reason
    if (existing?.status === "pending") throw new HttpError(409, TRANSFER_PENDING);
    if (!owner || !tokenMatchesOwner(user.claims ?? { uid: user.uid }, owner) || owner.gen !== user.ownerGen) throw new HttpError(409, "Ownership changed under you. Reload and try again.");
    const rowBad = rowProblem(row.data() as Record<string, unknown> | undefined);
    if (rowBad) throw new HttpError(400, rowBad);
    for (const [i, r] of rows.entries()) if (!r.exists) throw new HttpError(400, `${alsoRemove[i]} is not on the staff or advisor list.`);
    // round 9 review: the last-super-admin rule holds through a transfer too (completion deletes the recipient's row and
    // the list's); a transfer to the only super admin, with nobody else on the list, stays allowed as before. The super
    // admin rows are read only when the list names one (no extra read for a plain transfer)
    if (rows.some((r) => r.get("role") === "superadmin")) {
      const supers = (await tx.get(adminDb().collection("access").where("role", "==", "superadmin"))).docs.filter((d) => d.id !== to && accessEmail(d.id) === d.id && isEduEmail(d.id));
      const listed = supers.filter((d) => alsoRemove.includes(d.id));
      if (listed.length && listed.length === supers.length) throw new HttpError(409, alsoRemoveLastSuper(listed[0].id));
    }
    const now = serverNow();
    const doc: TransferDoc = {
      id,
      status: "pending",
      from: { email: user.email, uid: user.uid },
      to: { email: to, uid: toUid },
      ownerGen: owner.gen + 1,
      alsoRemove,
      initiatedAt: Timestamp.fromMillis(now),
      effectiveAt: Timestamp.fromMillis(now + TRANSFER_WINDOW_MS),
      completedAt: null,
      cancelledAt: null,
      cancelledBy: null,
    };
    await appendAudit(tx, actorOf(user), {
      type: "owner.transfer_initiated",
      target: { email: to },
      details: { transferId: id, effectiveAt: doc.effectiveAt.toDate().toISOString(), alsoRemove },
    });
    tx.set(transferRef(), doc);
    tx.set(ownerRef(), { ...owner, gen: owner.gen + 1, transferId: id, pendingEffectiveAt: doc.effectiveAt, pendingTo: doc.to });
    stageTransferLog(tx, user.email, "ownership_transfer_started", doc);
    return doc;
  });
  pendingMemo = { id, effectiveAt: transfer.effectiveAt.toMillis(), fromUid: user.uid, toUid };
  return transfer;
}

// ---------- transfer: cancel ----------
/** §3.1 owner.transfer_refused_after_effective: a cancel at or after the effective time is answered 409 "Too late" and
 *  recorded. Best effort, after the completion's own transaction: the answer is the same 409 either way, and the
 *  completion entry (with its trigger) is already on the chain. */
export async function recordRefusedCancel(user: User, transferId: string | null, effectiveAtMs: number): Promise<void> {
  await appendAuditNow(actorOf(user), {
    type: "owner.transfer_refused_after_effective",
    details: { transferId, effectiveAt: new Date(effectiveAtMs).toISOString() },
  }).catch(() => undefined);
}

export async function cancelTransfer(user: User, body: { id?: unknown }): Promise<TransferDoc> {
  if (!user.owner) throw new HttpError(403, "Only the owner who started the transfer can cancel it.");
  const id = typeof body.id === "string" ? body.id : "";
  const db = adminDb();
  const out = await db.runTransaction(async (tx) => {
    const [o, t] = await tx.getAll(ownerRef(), transferRef());
    const owner = parseOwnerDoc(o);
    const transfer = parseTransferDoc(t);
    if (!owner || !transfer || transfer.status !== "pending") throw new HttpError(409, "No transfer is pending.");
    if (transfer.from.uid !== user.uid || owner.uid !== user.uid) throw new HttpError(403, "Only the owner who started the transfer can cancel it.");
    if (!id || id !== transfer.id) throw new HttpError(409, "That isn't the pending transfer. Reload and try again.");
    const now = serverNow();
    if (now >= transfer.effectiveAt.toMillis()) {
      // at or after the effective time the cancel is too late: this request completes the transfer instead
      const result = await applyCompletion(tx, owner, transfer, now, actorOf(user));
      return { kind: "too_late" as const, result, transfer };
    }
    const cancelled: TransferDoc = { ...transfer, status: "cancelled", cancelledAt: Timestamp.fromMillis(now), cancelledBy: user.email };
    await appendAudit(tx, actorOf(user), { type: "owner.transfer_cancelled", target: { email: transfer.to.email }, details: { transferId: transfer.id, by: "owner" } });
    tx.set(transferRef(), cancelled);
    tx.set(ownerRef(), { ...owner, gen: owner.gen + 1, pendingEffectiveAt: null, pendingTo: null });
    stageTransferLog(tx, user.email, "ownership_transfer_cancelled", cancelled, { cancelledBy: user.email });
    return { kind: "cancelled" as const, transfer: cancelled };
  });
  if (out.kind === "too_late") {
    pendingMemo = null;
    await afterCompletion(out.result);
    await recordRefusedCancel(user, out.transfer.id, out.transfer.effectiveAt.toMillis());
    throw new HttpError(409, tooLateMessage(out.transfer.effectiveAt.toMillis()));
  }
  pendingMemo = null;
  return out.transfer;
}

// ---------- transfer: completion (lazy, idempotent) ----------
export type CompletionOutcome =
  | { kind: "noop" }
  | { kind: "cancelled"; why: "system:owner_changed" | "system:recipient_ineligible"; transfer: TransferDoc }
  | { kind: "completed"; transfer: TransferDoc; owner: OwnerDoc; removedRows: string[]; revokeUids: { uid: string; email: string }[] };

const MAX_TX_OPS = 500;

/** The one transaction (§2.3 steps 1–8), shared by the lazy completion and a too-late cancel. `now` is server time;
 *  authority comes from `transfer.effectiveAt`, and `since` is set to it, not to now. `owner` and `transfer` are the
 *  docs the caller read inside this same transaction (step 1: Firestore holds them for the commit, so a second read
 *  would only cost two more reads). */
async function applyCompletion(tx: Transaction, owner: OwnerDoc, transfer: TransferDoc, now: number, trigger: AuditActor): Promise<CompletionOutcome> {
  const db = adminDb();
  if (transfer.status !== "pending") return { kind: "noop" };
  if (now < transfer.effectiveAt.toMillis()) return { kind: "noop" };
  const effectiveAtMs = transfer.effectiveAt.toMillis();
  const cancel = async (why: "system:owner_changed" | "system:recipient_ineligible"): Promise<CompletionOutcome> => {
    const cancelled: TransferDoc = { ...transfer, status: "cancelled", cancelledAt: Timestamp.fromMillis(now), cancelledBy: why };
    await appendAudit(tx, SYSTEM_ACTOR, { type: "owner.transfer_cancelled", target: { email: transfer.to.email }, details: { transferId: transfer.id, by: why, trigger: trigger.email } });
    tx.set(transferRef(), cancelled);
    tx.set(ownerRef(), { ...owner, gen: owner.gen + 1, pendingEffectiveAt: null, pendingTo: null });
    stageTransferLog(tx, "system", "ownership_transfer_cancelled", cancelled, { cancelledBy: why });
    return { kind: "cancelled", why, transfer: cancelled };
  };
  // 2. the owner must still be the one who initiated it
  if (owner.uid !== transfer.from.uid || owner.gen !== transfer.ownerGen) return cancel("system:owner_changed");
  // 3. the recipient must still be eligible (reads first: Firestore wants every read before any write)
  const to = transfer.to.email;
  const from = transfer.from.email;
  const removeEmails = [...new Set([to, from, ...transfer.alsoRemove])];
  const rowSnaps = await tx.getAll(...removeEmails.map(accessRef));
  const toRow = rowSnaps[0].data() as Record<string, unknown> | undefined;
  const usersFrom = await tx.get(db.collection("users").doc(from));
  const usersTo = await tx.get(db.collection("users").doc(to));
  const fromWorkspaceIds: string[] = Array.isArray(usersFrom.get("workspaceIds")) ? usersFrom.get("workspaceIds").filter((x: unknown): x is string => typeof x === "string") : [];
  const wsSnaps = fromWorkspaceIds.length ? await tx.getAll(...fromWorkspaceIds.map((id) => db.collection("workspaces").doc(id))) : [];
  const toMemberSnaps = fromWorkspaceIds.length ? await tx.getAll(...fromWorkspaceIds.map((id) => db.collection("workspaces").doc(id).collection("members").doc(to))) : [];
  const authUser = await lookupAuthUser(to);
  if (rowProblem(toRow) || !authUser || authUser.uid !== transfer.to.uid || authUserProblem(authUser) || recipientAddressProblem(to)) {
    return cancel("system:recipient_ineligible");
  }
  const googleSub = (authUser.providerData ?? []).find((p) => p.providerId === "google.com") as { uid?: string } | undefined;
  // 4–8: writes
  const removedRows = removeEmails.filter((_, i) => rowSnaps[i].exists);
  const events: Parameters<typeof appendAudit>[2] = [
    {
      type: "owner.transfer_completed",
      target: { email: to },
      details: {
        transferId: transfer.id,
        from,
        to,
        effectiveAt: transfer.effectiveAt.toDate().toISOString(),
        completedAt: new Date(now).toISOString(),
        lagMs: Math.max(0, Math.round(now - effectiveAtMs)),
        trigger: trigger.email,
        alsoRemove: transfer.alsoRemove,
      },
    },
    ...removedRows.map((email) => ({
      type: "access.removed" as const,
      target: { email },
      details: { previousRole: str(rowSnaps[removeEmails.indexOf(email)].get("role")) || null, via: "ownership_transfer", transferId: transfer.id },
    })),
  ];
  await appendAudit(tx, SYSTEM_ACTOR, events);
  let ops = 2 + events.length;
  const newOwner: OwnerDoc = {
    email: to,
    uid: transfer.to.uid,
    googleSub: googleSub?.uid ?? "",
    since: transfer.effectiveAt,
    gen: owner.gen + 1,
    transferId: transfer.id,
    previous: { email: from, uid: transfer.from.uid },
    pendingEffectiveAt: null,
    pendingTo: null,
  };
  tx.set(ownerRef(), newOwner);
  const completed: TransferDoc = { ...transfer, status: "completed", completedAt: Timestamp.fromMillis(now) };
  tx.set(transferRef(), completed);
  stageTransferLog(tx, "system", "ownership_transfer_completed", completed);
  ops += 3;
  for (const email of removedRows) {
    tx.delete(accessRef(email));
    tx.delete(db.collection("ask_prefs").doc(email));
    tx.delete(db.collection("user_prefs").doc(email)); // round 11: the walkthrough flag goes with the access
    ops += 3;
  }
  // 7. workspaces: the previous owner's memberships go; where they owned the workspace, the new owner owns it
  const toIds = new Set<string>(Array.isArray(usersTo.get("workspaceIds")) ? usersTo.get("workspaceIds").filter((x: unknown): x is string => typeof x === "string") : []);
  const movedOwnership: string[] = [];
  fromWorkspaceIds.forEach((wsId, i) => {
    const ws = wsSnaps[i];
    tx.delete(db.collection("workspaces").doc(wsId).collection("members").doc(from));
    ops += 1;
    if (!ws.exists) return;
    if (ws.get("ownerEmail") === from) {
      tx.set(db.collection("workspaces").doc(wsId), { ownerEmail: to }, { merge: true });
      tx.set(db.collection("workspaces").doc(wsId).collection("members").doc(to), { role: "owner", invitedBy: from, createdAt: Timestamp.fromMillis(now) }, { merge: true });
      toIds.add(wsId);
      movedOwnership.push(wsId);
      ops += 2;
    } else if (!toMemberSnaps[i].exists) {
      // the new owner gets every workspace the previous owner could reach (admin keeps the workspace's own owner)
      tx.set(db.collection("workspaces").doc(wsId).collection("members").doc(to), { role: "admin", invitedBy: from, createdAt: Timestamp.fromMillis(now) });
      toIds.add(wsId);
      ops += 1;
    }
  });
  if (usersFrom.exists) {
    tx.set(db.collection("users").doc(from), { workspaceIds: [], personalWorkspaceId: null, updatedAt: Timestamp.fromMillis(now) }, { merge: true });
    ops += 1;
  }
  const personal = typeof usersTo.get("personalWorkspaceId") === "string" ? (usersTo.get("personalWorkspaceId") as string) : (movedOwnership[0] ?? null);
  tx.set(db.collection("users").doc(to), { workspaceIds: [...toIds], personalWorkspaceId: personal, updatedAt: Timestamp.fromMillis(now), ...(usersTo.exists ? {} : { createdAt: Timestamp.fromMillis(now) }) }, { merge: true });
  ops += 1;
  if (ops > MAX_TX_OPS) throw new HttpError(503, `The transfer touches ${ops} documents, more than one transaction can hold (${MAX_TX_OPS}). Ask the project owner to run it with fewer workspaces.`);
  const revokeUids = [{ uid: transfer.from.uid, email: from }, ...transfer.alsoRemove.map((email) => ({ uid: "", email }))];
  return { kind: "completed", transfer: completed, owner: newOwner, removedRows, revokeUids };
}

/** After a committed completion: sessions revoked (best effort, logged), both sides told. */
async function afterCompletion(out: CompletionOutcome): Promise<void> {
  pendingMemo = null;
  if (out.kind === "cancelled") {
    return;
  }
  if (out.kind !== "completed") return;
  // this instance's 30-second workspace lists of both people are stale now (the new owner owns the old owner's
  // workspaces); other instances catch up within their 30 s (GET /api/terms reads the users doc directly)
  const { forgetWorkspaces } = await import("./workspaces");
  forgetWorkspaces(out.transfer.to.email);
  forgetWorkspaces(out.transfer.from.email);
  // PR Q: the access rows the completion deleted are not answered from this instance's cache any more
  for (const email of out.removedRows) forgetNoAccess(email);
  for (const { uid, email } of out.revokeUids) {
    await revokeSessionsByUid(uid || null, email, { reason: "ownership_transferred", transferId: out.transfer.id });
  }
}

/** Run the completion if a transfer is pending and due. Safe to call from many requests at once: one transaction
 *  wins, the rest see "not pending" and do nothing. */
export async function completeTransferIfDue(trigger: AuditActor = SYSTEM_ACTOR): Promise<CompletionOutcome> {
  const db = adminDb();
  const out = await db.runTransaction(async (tx) => {
    const [o, t] = await tx.getAll(ownerRef(), transferRef());
    const owner = parseOwnerDoc(o);
    const transfer = parseTransferDoc(t);
    if (!owner || !transfer || transfer.status !== "pending") return { kind: "noop" } as CompletionOutcome;
    const now = serverNow();
    if (now < transfer.effectiveAt.toMillis()) return { kind: "noop" } as CompletionOutcome;
    return applyCompletion(tx, owner, transfer, now, trigger);
  });
  if (out.kind !== "noop") await afterCompletion(out);
  else if (pendingMemo && pendingDue()) pendingMemo = null; // someone else completed or cancelled it
  return out;
}

// ---------- what /api/me and Settings show ----------
export interface TransferView {
  id: string;
  status: TransferStatus;
  from: string;
  to: string;
  initiatedAt: string;
  effectiveAt: string;
  completedAt: string | null;
  cancelledAt: string | null;
  cancelledBy: string | null;
  alsoRemove: string[];
}

export const transferView = (t: TransferDoc): TransferView => ({
  id: t.id,
  status: t.status,
  from: t.from.email,
  to: t.to.email,
  initiatedAt: t.initiatedAt.toDate().toISOString(),
  effectiveAt: t.effectiveAt.toDate().toISOString(),
  completedAt: t.completedAt?.toDate().toISOString() ?? null,
  cancelledAt: t.cancelledAt?.toDate().toISOString() ?? null,
  cancelledBy: t.cancelledBy,
  alsoRemove: t.alsoRemove,
});

/** The latest transfer doc (1 read), for the owner (any status) or the recipient (pending only). */
export async function transferFor(user: User): Promise<TransferView | null> {
  const t = parseTransferDoc(await transferRef().get());
  if (!t) return null;
  if (user.owner) return transferView(t);
  if (t.status === "pending" && t.to.uid === user.uid && t.to.email === user.email) return transferView(t);
  return null;
}

/** The pending transfer as /api/me reports it to the owner and the recipient only (§2.3), from the owner doc. */
export function ownerTransferOf(owner: OwnerDoc | null, user: Pick<User, "uid" | "email" | "owner">, now = serverNow()) {
  if (!owner?.pendingEffectiveAt || !owner.pendingTo || !owner.transferId) return null;
  const recipient = owner.pendingTo.uid === user.uid && owner.pendingTo.email === user.email;
  if (!user.owner && !recipient) return null;
  return { id: owner.transferId, from: owner.email, to: owner.pendingTo.email, effectiveAt: owner.pendingEffectiveAt.toDate().toISOString(), serverNow: new Date(now).toISOString() };
}

/** Eligible recipients for the transfer dialog's select (a second typo defence; the server re-checks everything):
 *  `.edu` admin / super admin rows whose Google account has signed in. One Auth lookup per candidate row. */
export async function eligibleRecipients(ownerEmail: string): Promise<{ email: string; name: string | null; role: Role }[]> {
  const rows = await adminDb().collection("access").get();
  const out: { email: string; name: string | null; role: Role }[] = [];
  for (const d of rows.docs) {
    const role = d.get("role");
    if (!isStaffRole(role) || role === "editor" || role === "viewer") continue;
    const email = d.id;
    if (email === ownerEmail || recipientAddressProblem(email)) continue;
    const authUser = await lookupAuthUser(email).catch(() => null);
    if (authUserProblem(authUser)) continue;
    out.push({ email, name: typeof d.get("name") === "string" ? d.get("name") : null, role });
  }
  return out.sort((a, b) => a.email.localeCompare(b.email));
}
