// What one lite access check (GET /api/me?lite=1) means for an open tab (round 6 §2.4, §2.6, §6, §7; round 5 live retest
// §12.1–12.2). Pure: no React, no Firebase, so node:test runs every rule here. The providers (AppProvider,
// AdvisorProvider) call these and only render the result; the server still decides everything.
import { formatEt, serverClock, serverOffsetMs } from "./countdown";
import type { Me } from "./types";

// ---------- an answer's outcome ----------
/** A 403 coded one of these means the account has no access at all (not one term, program or student refused). */
export const DENIAL_CODES: ReadonlySet<string> = new Set(["access_ended", "no_access", "ownership_transferred"]);

/** The sign-in or the access itself is gone: any 401, or a 403 coded as a denial (firebaseAdmin.noAccessError). */
export const isDenial = (status: number, code: string | null | undefined): boolean =>
  status === 401 || (status === 403 && !!code && DENIAL_CODES.has(code));

export type CheckResult = "ok" | "denied" | "unavailable" | "other";

/** A failed lite check, sorted: a denial locks; a 5xx (503 quota, 500) or no answer at all (offline, a dropped
 *  connection: fetch throws without a status; round 10, F1: a call cut off by its time limit, status 0) means the
 *  access can't be confirmed; anything else changes nothing. */
export function classifyCheckError(e: unknown): Exclude<CheckResult, "ok"> {
  const status = (e as { status?: unknown } | null)?.status;
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof status !== "number" || status === 0) return "unavailable";
  if (isDenial(status, typeof code === "string" ? code : null)) return "denied";
  return status >= 500 ? "unavailable" : "other";
}

// ---------- client fail-closed (§7) ----------
/** Two checks in a row that couldn't confirm the access: edit, download and email controls pause, and protected data
 *  blanks, until a check succeeds. */
export const UNCONFIRMED_AFTER = 2;
/** After the first failed check, one more check this soon (once per run of failures), so an outage is noticed in
 *  seconds rather than at the next 5-minute check. Not a loop: a second failure waits for the usual triggers. */
export const CONFIRM_RETRY_MS = 15_000;

export interface CheckState {
  /** Failed checks in a row (503, 5xx, no answer). */
  failures: number;
  unconfirmed: boolean;
}
export const CHECK_START: CheckState = { failures: 0, unconfirmed: false };

/** The state after one check, and whether to run the one confirming retry now. A success clears everything; a denial or
 *  another refusal leaves the count alone (the tab locks, or the answer said nothing about the access). */
export function afterCheck(state: CheckState, result: CheckResult): CheckState & { retry: boolean } {
  if (result === "ok") return { failures: 0, unconfirmed: false, retry: false };
  if (result !== "unavailable") return { ...state, retry: false };
  const failures = state.failures + 1;
  return { failures, unconfirmed: state.unconfirmed || failures >= UNCONFIRMED_AFTER, retry: failures === 1 };
}

/** The banner while the access can't be confirmed. */
export const UNCONFIRMED_BANNER =
  "Can't confirm your access right now, so editing, downloads and email are paused. They come back on their own as soon as the check works again.";

// ---------- what every answer refreshes (§6: the watermark's IP; §2.3: the server-time offset) ----------
export interface LiveFields {
  /** The caller's address as the server saw it on the latest answer (null: unknown). */
  clientIp: string | null;
  /** serverNow − the browser's clock at that answer. */
  offsetMs: number;
}
/** From any /api/me answer (full or lite): the IP for the watermark and the server-time offset for countdowns. */
export const liveFieldsOf = (me: Pick<Me, "clientIp" | "serverNow">, clientNow = Date.now()): LiveFields => ({
  clientIp: typeof me.clientIp === "string" && me.clientIp.trim() ? me.clientIp.trim() : null,
  offsetMs: serverOffsetMs(me.serverNow, clientNow),
});

// ---------- the lock screen (§2.6) ----------
/** Copied word for word from owner.ts IDENTITY_MISMATCH (a test keeps the two equal). */
export const IDENTITY_MISMATCH =
  "This Google account was re-created, so it no longer holds app ownership. See the recovery steps in the handoff guide.";
/** Round 10 (F2): copied word for word from operator.ts OPERATOR_MISMATCH (a test keeps the two equal). */
export const OPERATOR_MISMATCH =
  "This Google account isn't the one pinned as the platform operator (it may have been re-created), so it has no access. The pin has to be updated on the server first.";
export const transferredText = (to: string, effectiveAt: string | number) =>
  `You're no longer the App owner. Ownership moved to ${to} on ${formatEt(effectiveAt)}.`;
/** A former owner's tab whose check answered 401 (the server revoked the sign-in with the completion before the check
 *  could ask why): the tab knows only that a transfer was due, so it says that, not more. */
export const dueTransferSignedOutText = (to: string, effectiveAt: string | number) =>
  `You were signed out. Ownership was set to move to ${to} at ${formatEt(effectiveAt)}; if it has, this account no longer has access. Sign in again to check.`;

export interface LockInput {
  accessCode?: Me["accessCode"] | null;
  ownershipMovedTo?: Me["ownershipMovedTo"] | null;
  /** What the tab knew before the check: the owner, with this pending transfer. */
  wasOwner?: boolean;
  ownerTransfer?: Me["ownerTransfer"] | null;
  offsetMs?: number;
  clientNow?: number;
}

/** The lock screen's sentence for an owner-related lock, or null (an ordinary removal: the tab just signs out). */
export function lockText(input: LockInput): string | null {
  if (input.accessCode === "ownership_transferred" && input.ownershipMovedTo) return transferredText(input.ownershipMovedTo.email, input.ownershipMovedTo.effectiveAt);
  if (input.accessCode === "owner_mismatch") return IDENTITY_MISMATCH;
  if (input.accessCode === "operator_mismatch") return OPERATOR_MISMATCH;
  const t = input.ownerTransfer;
  if (input.wasOwner && t) {
    const due = Date.parse(t.effectiveAt);
    if (Number.isFinite(due) && serverClock(input.offsetMs ?? 0, input.clientNow ?? Date.now()) >= due) return dueTransferSignedOutText(t.to, t.effectiveAt);
  }
  return null;
}

// ---------- ownership as an open tab sees it change ----------
export const BECAME_OWNER = "You're now the App owner.";
export const RECIPIENT_TRANSFER_CANCELLED = "The ownership transfer to you was cancelled.";

type OwnerView = Pick<Me, "owner" | "ownerTransfer">;
/** What a lite check says happened to ownership since the last answer, in words for a notice, or null. */
export function ownershipNotice(prev: OwnerView, next: OwnerView): string | null {
  if (!prev.owner && next.owner) return BECAME_OWNER;
  if (!prev.owner && !next.owner && prev.ownerTransfer && !next.ownerTransfer) return RECIPIENT_TRANSFER_CANCELLED;
  return null;
}

/** Whether this tab arms the one-shot timer at the effective time: the owner and the recipient of a pending transfer. */
export const armsTransferTimer = (me: Pick<Me, "ownerTransfer">): boolean => !!me.ownerTransfer?.effectiveAt;

/** The recipient's tab asks a full /api/me to confirm a transfer the lite answers stopped showing, at most this often. */
export const RECIPIENT_CONFIRM_MS = 30 * 60_000;

/**
 * The recipient's view of a lite answer. A lite /api/me tells the recipient about a pending transfer only when the
 * server instance answering has read system/owner (the per-instance memo, R6-20), so a lite answer WITHOUT the
 * transfer is not proof that it was cancelled. For a recipient (never for the owner, whose every answer reads the doc)
 * the transfer on screen stays, and a full /api/me (which always reads the doc) is asked to confirm: at once when the
 * effective time's timer woke the check, otherwise at most once per RECIPIENT_CONFIRM_MS. Only a full answer may take
 * the banner away (or say it was cancelled).
 */
export function recipientLiteView(
  was: Pick<Me, "owner" | "ownerTransfer"> | null,
  lite: Pick<Me, "owner" | "ownerTransfer">,
  opts: { trigger: string; sinceConfirmMs: number },
): { ownerTransfer: Me["ownerTransfer"]; confirm: boolean } {
  if (!was || was.owner || lite.owner || !was.ownerTransfer) return { ownerTransfer: lite.ownerTransfer, confirm: false };
  const atDeadline = opts.trigger === "transfer";
  if (lite.ownerTransfer) return { ownerTransfer: lite.ownerTransfer, confirm: atDeadline };
  return { ownerTransfer: was.ownerTransfer, confirm: atDeadline || opts.sinceConfirmMs >= RECIPIENT_CONFIRM_MS };
}

// ---------- an advisor's permissions, changed live (§12.1, §12.2) ----------
type Perms = Pick<Me, "canEdit" | "canDownload">;
/** One clear notice when an open advisor tab's permissions change (never a sign-out), or null when nothing changed. */
export function permissionChangeNotice(prev: Perms, next: Perms): string | null {
  const parts: string[] = [];
  if (prev.canEdit && !next.canEdit) parts.push("Your access changed to Read only. You can still ask for changes.");
  if (!prev.canEdit && next.canEdit) parts.push("Your access changed to Can edit.");
  if (!prev.canDownload && next.canDownload) parts.push("Downloads are now on for your access.");
  if (prev.canDownload && !next.canDownload) parts.push("Downloads are now off for your access.");
  return parts.length ? parts.join(" ") : null;
}

/** The advisor home's stamp and the sentence under its title, from the live permission. */
export function advisorStamp(canEdit: boolean): { stamp: string; blurb: string } {
  return canEdit
    ? { stamp: "CAN EDIT", blurb: "You can change sections for your students directly; each change is saved and can be reverted under My changes." }
    : { stamp: "READ ONLY · REQUESTS", blurb: "Section changes are requests that staff approve or reject." };
}
