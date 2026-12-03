// Server only. Roles, highest first: the App owner (round 6: one server-only document, system/owner, matched by uid,
// email and Google sub; no row, no address in code or env; owner.ts), or an access/{email} doc with role "superadmin";
// then access/{email} admin/editor; then (round 5) viewer, read-only staff; then (brief 4) access/{email} advisor,
// scoped to programs and terms and only until its `expiresAt`. Everyone listed must be a .edu address. Being .edu
// alone is never enough. A workspace invite does not grant sign-in. No address is hard-coded anywhere (a guard test
// fails on one); the one-time bootstrap is BOOTSTRAP_OWNER_EMAIL, read only by owner.claimBootstrapOwner.
import type { Role, StaffRole } from "./types";

const ADDRESS = /^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;

export const UNLISTED_INVITE_MESSAGE = "Ask a super admin to add this person first.";

/** cmu.edu, andrew.cmu.edu, and any other .edu. `user@school.edu.com` is not .edu. */
export function isEduEmail(email: string): boolean {
  const domain = email.toLowerCase().split("@")[1] ?? "";
  return domain === "edu" || domain.endsWith(".edu");
}

export function staffAddError(email: string): string | null {
  if (!accessEmail(email)) return "Enter one exact email address, like name@andrew.cmu.edu.";
  if (!isEduEmail(email)) return "Staff accounts must end in .edu (for example name@andrew.cmu.edu).";
  return null;
}

/** The furthest a Date reaches either side of 1970 (±8.64e15 ms); a stored number past it is no instant at all. */
const DATE_LIMIT_MS = 8.64e15;

/** A Firestore Timestamp (toMillis / toDate / seconds), a Date, an ISO string or epoch ms → ms, else null. A value no
 *  Date can hold (a hand-written 1e17, `{seconds: 1e14}`) is null too, so `new Date(t).toISOString()` never throws on
 *  what a row holds and one odd row can't fail a whole list (security T1.2: the access review answered 500). */
export function expiresAtOf(v: unknown): number | null {
  const t = millisOf(v);
  return t !== null && Number.isFinite(t) && Math.abs(t) <= DATE_LIMIT_MS ? t : null;
}

function millisOf(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? v.getTime() : null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  if (typeof v === "object") {
    const o = v as { toMillis?: () => number; toDate?: () => Date; seconds?: unknown; _seconds?: unknown };
    if (typeof o.toMillis === "function") return o.toMillis();
    if (typeof o.toDate === "function") return o.toDate().getTime();
    const s = typeof o.seconds === "number" ? o.seconds : typeof o._seconds === "number" ? o._seconds : null;
    if (s !== null) return s * 1000;
  }
  return null;
}

/** access/{email}.role from either form `roleFor` accepts: the bare role string, or the whole doc. */
export const storedRoleOf = (stored: unknown): unknown =>
  typeof stored === "string" ? stored : stored && typeof stored === "object" ? (stored as { role?: unknown }).role : null;

/**
 * `stored` = access/{email}.role, or the whole access doc (needed for an advisor's `expiresAt`). A stored super admin,
 * admin, editor or viewer needs .edu; an advisor needs .edu and an end date still ahead, checked here on EVERY request
 * (a bare "advisor" string has no date, so it never counts). A removed row is null. The App owner is not a row: with no
 * qualifying row, firebaseAdmin.verifyUser reads system/owner (owner.ts) and grants "superadmin" on a full identity match.
 */
export function roleFor(email: string, emailVerified: boolean, stored: unknown = null, now = Date.now()): Role | null {
  const e = email.toLowerCase();
  if (!e || !emailVerified) return null;
  if (!isEduEmail(e)) return null;
  const role = storedRoleOf(stored);
  if (role === "superadmin" || role === "admin" || role === "editor" || role === "viewer") return role;
  if (role === "advisor") {
    const exp = stored && typeof stored === "object" ? expiresAtOf((stored as { expiresAt?: unknown }).expiresAt) : null;
    return exp !== null && exp > now ? "advisor" : null;
  }
  return null;
}

const RANK: Record<Role, number> = { advisor: 0, viewer: 1, editor: 2, admin: 3, superadmin: 4 };
/** superadmin > admin > editor > viewer > advisor: each role can do everything the ones below it can. Staff reads ask
 *  for "viewer" and writes for "editor", so an advisor never passes either (firebaseAdmin.requireRole also says so in
 *  plain words) and a viewer passes only the reads. */
export const hasRole = (role: Role | null, needed: Role) => role !== null && RANK[role] >= RANK[needed];

export const isStaffRole = (role: Role | null | undefined): role is StaffRole =>
  role === "superadmin" || role === "admin" || role === "editor" || role === "viewer";

/** The staff roles, which Add and a role change both take (round 10, O1: a super admin added in one step, after a
 *  confirm; the add-only list is retired with its type). */
export const STAFF_ROLES: readonly StaffRole[] = ["superadmin", "admin", "editor", "viewer"];

/** Lower-cased exact address, or null: one "@", none leading, ≤ 254 chars, no "/" (it is a Firestore doc id). */
export function accessEmail(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const e = v.trim().toLowerCase();
  return e.length <= 254 && ADDRESS.test(e) ? e : null;
}

/** Workspace owners may invite only people already on the staff list. */
export function inviteError(email: string, allowlisted: boolean): string | null {
  if (!accessEmail(email)) return "Enter a complete email address.";
  if (!allowlisted) return UNLISTED_INVITE_MESSAGE;
  return null;
}

/** Optional display name. Empty/missing → null. Returns undefined when the value is present but invalid. */
export function accessName(v: unknown): string | null | undefined {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string") return undefined;
  const name = v.trim().replace(/\s+/g, " ");
  if (!name) return null;
  return name.length <= 80 ? name : undefined;
}

/** Always on. Real Andrew IDs and names are the normal term mode. */
export const realDataApproved = () => true;
