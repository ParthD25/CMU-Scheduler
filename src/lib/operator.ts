// Server only (round 10, F2). The platform operator: one personal Google account, named only in the server's env, with
// super admin access to every workspace (owner decision 7: protected, disclosed, audited).
//   - Set by PLATFORM_OPERATOR_EMAIL (Vercel env only, never the repo: a guard test fails on a personal address). A .edu
//     value is refused, since .edu people are staff rows on the Access page. Unset (or refused): nothing here runs and
//     no request costs anything more.
//   - Who: the token's verified email equals that value, Google is the sign-in provider, the uid equals the pin, and the
//     Google sub equals the pinned one (PLATFORM_OPERATOR_GOOGLE_SUB, else the sub captured with the uid). The uid pin
//     is PLATFORM_OPERATOR_UID, else the server-only doc system/operator, read only for this one address (1 read; a
//     found doc is remembered 60 s per instance, a missing one is read again).
//   - Capture: with no PLATFORM_OPERATOR_UID and no doc for this address, the full /api/me (the first call of every
//     sign-in) writes system/operator {email, uid, googleSub, capturedAt} in ONE transaction with the chain entry
//     operator.pinned (2 reads: the pin and system/owner, + the chain's 1 read, 1 write + the entry and head). Until then
//     the lite check and every other route answer "no access" for the address: fail closed. The owner then pins the uid
//     in env. The address system/owner holds is never captured (round 10 review).
//   - What it gets (firebaseAdmin.verifyUser): role superadmin and `operator: true`, full permissions, admin of every
//     workspace (workspaces.ts), and the owner powers (hasOwnerPowers); never the App owner's own (assertOwner: no
//     handover, no choosing co-owners). The App owner is checked first and always wins, and the owner's address from
//     another account stays the owner's lock, never the operator (round 10 review). It has no access row, so nobody can
//     remove or demote it on the Access page.
//   - The chain names it with role "operator" (audit-actor.ts; the engine's twin is scheduler/audit_chain.py actor_of).
// This is the ONLY file that writes system/operator.
import type { DocumentReference } from "firebase-admin/firestore";
import { appendAudit, type AuditActor } from "./audit-chain";
import { serverTimestamp } from "./clock";
import { adminDb, type User } from "./firebaseAdmin";
import { googleSubOf, isVerifiedGoogle, readOwnerIn, type OwnerClaims } from "./owner";
import { permissionsOf } from "./permissions";
import { accessEmail, isEduEmail } from "./roles";

export const OPERATOR_DOC = "system/operator";
/** A found pin is remembered this long per server instance; a missing one is read again on the next request. */
export const OPERATOR_PIN_TTL_MS = 60_000;
/** requireOperator: the operator's own routes (Monitor, stream O) want a sign-in at most this old. */
export const OPERATOR_FRESH_S = 3_600;

/** The lock screen's sentence for the operator's address signed in from another Google account than the pinned one
 *  (access-state.ts keeps a copy for the browser; a test keeps the two equal). */
export const OPERATOR_MISMATCH =
  "This Google account isn't the one pinned as the platform operator (it may have been re-created), so it has no access. The pin has to be updated on the server first.";
export const OPERATOR_ONLY = "Only the platform operator can do this.";
export const OPERATOR_NETWORK_REFUSED = "This can be opened only from the networks the server allows.";

/** The operator's address: PLATFORM_OPERATOR_EMAIL lower-cased, one exact address, not .edu; else null (off). */
export function operatorEmail(env: Record<string, string | undefined> = process.env): string | null {
  const email = accessEmail(env.PLATFORM_OPERATOR_EMAIL ?? "");
  return email && !isEduEmail(email) ? email : null;
}

/** Whether a signed-in user is the platform operator: the flag verifyUser sets, only with the super admin role it gives
 *  (no read). Round 10 review: the operator owns no workspace, so nothing may fall back to "the first of its list". */
export const isOperator = (user: Pick<User, "role" | "operator">): boolean => user.operator === true && user.role === "superadmin";

/** Whether `email` is the configured operator's address (no read; false while the setting is off). */
export const isOperatorEmail = (email: string, env: Record<string, string | undefined> = process.env): boolean => {
  const configured = operatorEmail(env);
  return configured !== null && email.toLowerCase() === configured;
};

const pinValue = (v: string | undefined): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

export interface OperatorPin {
  email: string;
  uid: string;
  googleSub: string | null;
}

const pinRef = () => adminDb().doc(OPERATOR_DOC) as DocumentReference;

function parsePin(data: Record<string, unknown> | undefined): OperatorPin | null {
  if (!data || typeof data.email !== "string" || typeof data.uid !== "string" || !data.uid) return null;
  return { email: data.email.toLowerCase(), uid: data.uid, googleSub: typeof data.googleSub === "string" && data.googleSub ? data.googleSub : null };
}

let pinMemo: { at: number; pin: OperatorPin } | null = null;
/** Drop this instance's copy of the captured pin (tests; a change to system/operator made here). */
export const forgetOperatorPin = (): void => {
  pinMemo = null;
};

/** The captured pin for `email` (system/operator: 1 read, a found doc remembered 60 s), or null when there is none for
 *  this address. A Firestore error throws, so the request fails instead of granting anything. */
async function capturedPin(email: string): Promise<OperatorPin | null> {
  if (pinMemo && pinMemo.pin.email === email && Date.now() - pinMemo.at < OPERATOR_PIN_TTL_MS) return pinMemo.pin;
  const pin = parsePin((await pinRef().get()).data() as Record<string, unknown> | undefined);
  pinMemo = pin ? { at: Date.now(), pin } : null;
  return pin && pin.email === email ? pin : null;
}

/** uid AND (when pinned) Google sub: the env sub pin wins over the captured one. */
function pinMatches(claims: OwnerClaims, pin: { uid: string; googleSub: string | null }, envSub: string | null): boolean {
  const wantSub = envSub ?? pin.googleSub;
  return claims.uid === pin.uid && (!wantSub || googleSubOf(claims) === wantSub);
}

/** What a token is to the operator setting: "operator" (a full match), "unpinned" (the right verified Google account,
 *  but no uid pin yet: only the full /api/me may capture it), "mismatch" (the operator's address from another account
 *  than the pinned one) or "none" (anyone else, the setting off, unverified, not Google). */
export type OperatorVerdict = "operator" | "unpinned" | "mismatch" | "none";

/** No read for anyone but the operator's address; for it, the pin doc only when PLATFORM_OPERATOR_UID isn't set. */
export async function operatorVerdict(claims: OwnerClaims, env: Record<string, string | undefined> = process.env): Promise<OperatorVerdict> {
  const configured = operatorEmail(env);
  if (!configured || (claims.email ?? "").toLowerCase() !== configured || !isVerifiedGoogle(claims)) return "none";
  const envUid = pinValue(env.PLATFORM_OPERATOR_UID);
  const envSub = pinValue(env.PLATFORM_OPERATOR_GOOGLE_SUB);
  if (envUid) return pinMatches(claims, { uid: envUid, googleSub: null }, envSub) ? "operator" : "mismatch";
  const pin = await capturedPin(configured);
  if (!pin) return envSub && googleSubOf(claims) !== envSub ? "mismatch" : "unpinned";
  return pinMatches(claims, pin, envSub) ? "operator" : "mismatch";
}

/**
 * The capture, on the full /api/me only: one transaction reads system/operator and, when it holds no pin for this
 * address, appends operator.pinned and writes the doc (a pin left for an earlier PLATFORM_OPERATOR_EMAIL is replaced,
 * and the entry says whose). Two first sign-ins at once: the second transaction re-reads and finds the first one's
 * pin. Returns the verdict after it. Never captures while PLATFORM_OPERATOR_UID is set, or without a Google sub, or
 * (round 10 review) the address system/owner holds: the owner's own account is the owner already, and any other one
 * at it is the round 6 lock, so a re-created account there is never pinned as the operator ("none").
 */
export async function captureOperatorPin(claims: OwnerClaims, env: Record<string, string | undefined> = process.env): Promise<OperatorVerdict> {
  const configured = operatorEmail(env);
  const email = (claims.email ?? "").toLowerCase();
  const sub = googleSubOf(claims);
  const envSub = pinValue(env.PLATFORM_OPERATOR_GOOGLE_SUB);
  if (!configured || email !== configured || !isVerifiedGoogle(claims) || !sub || pinValue(env.PLATFORM_OPERATOR_UID)) return "none";
  if (envSub && sub !== envSub) return "mismatch";
  const pin = await adminDb().runTransaction(async (tx): Promise<OperatorPin | null> => {
    const existing = parsePin((await tx.get(pinRef())).data() as Record<string, unknown> | undefined);
    if (existing && existing.email === configured) return existing;
    if ((await readOwnerIn(tx))?.email === email) return null; // the App owner's address (round 10 review)
    const actor: AuditActor = { email, uid: claims.uid, role: "operator", kind: "user", operator: true };
    await appendAudit(tx, actor, { type: "operator.pinned", target: { email }, details: { uid: claims.uid, replaced: existing?.email ?? null } });
    tx.set(pinRef(), { email, uid: claims.uid, googleSub: sub, capturedAt: serverTimestamp() });
    return { email, uid: claims.uid, googleSub: sub };
  });
  if (!pin) return "none";
  pinMemo = { at: Date.now(), pin };
  return pinMatches(claims, pin, envSub) ? "operator" : "mismatch";
}

/** /api/me (full) for the operator's address before its uid is pinned: capture it, and on a match carry this request on
 *  as the operator (role superadmin, full permissions), as verifyUser would have. */
export async function pinOperatorAtSignIn(user: User): Promise<void> {
  const verdict = await captureOperatorPin(user.claims ?? { uid: user.uid, email: user.email });
  user.operatorUnpinned = false;
  if (verdict === "operator") {
    user.role = "superadmin";
    user.operator = true;
    user.permissions = permissionsOf("superadmin", null);
  } else if (verdict === "mismatch") {
    user.operatorMismatch = true;
  }
}

// ---------- MONITOR_ALLOWED_IPS (requireOperator) ----------
/** An address as a number and its width, or null: dotted IPv4, or IPv6 with at most one "::" (request-context.validIp
 *  gives addresses in these two forms; "[…]" and ports are already gone). */
function ipBits(ip: string): { bits: bigint; width: 32 | 128 } | null {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    const parts = ip.split(".").map(Number);
    if (parts.some((p) => p > 255)) return null;
    return { bits: parts.reduce((a, p) => (a << 8n) | BigInt(p), 0n), width: 32 };
  }
  if (!/^[0-9a-f:]+$/.test(ip)) return null;
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const groups = (h: string) => (h ? h.split(":") : []);
  const head = groups(halves[0]);
  const tail = halves.length === 2 ? groups(halves[1]) : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0) return null;
  const all = [...head, ...Array<string>(fill).fill("0"), ...tail];
  if (all.length !== 8 || !all.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return { bits: all.reduce((a, g) => (a << 16n) | BigInt(parseInt(g, 16)), 0n), width: 128 };
}

/**
 * MONITOR_ALLOWED_IPS: comma-separated addresses or CIDR ranges, IPv4 or IPv6 ("local" matches the emulator stack, where
 * request-context gives every request that address). Unset or empty: any address. Set: the request's address as the
 * server sees it must be in it, and an unknown address (null) is refused; an entry that doesn't parse matches nothing.
 */
export function monitorIpAllowed(ip: string | null, raw: string | undefined = process.env.MONITOR_ALLOWED_IPS): boolean {
  const entries = (raw ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!entries.length) return true;
  if (!ip) return false;
  const addr = ip.trim().toLowerCase();
  const a = ipBits(addr);
  return entries.some((entry) => {
    if (entry === addr) return true;
    const m = /^([^/]+)(?:\/(\d{1,3}))?$/.exec(entry);
    const net = m ? ipBits(m[1]) : null;
    if (!a || !net || a.width !== net.width) return false;
    const len = m![2] === undefined ? net.width : Number(m![2]);
    if (len > net.width) return false;
    const shift = BigInt(net.width - len);
    return a.bits >> shift === net.bits >> shift;
  });
}
