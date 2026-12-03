// The words of the App owner's screens (round 6 §2.6, §3.7, §4.1, §4.3): Settings › Ownership, System and the model
// key, the Access page's owner line and "Sign out everywhere", the permanent delete. Pure, so the
// sentences are tested in node; plain words for the program office, names of server settings only, never a value.
import { formatEt, formatEtDate, formatEtShort } from "./countdown";
import type { ChainStatusView, EnvState, SignoutAnswer, TransferView, VerifyAnswer } from "./types";

const n = (x: number) => (Number.isFinite(x) ? x : 0).toLocaleString("en-US");

// ---------- Ownership ----------
/** The handoff's waiting time (round 9: 48 hours, the meeting's "48 h handoff"; was 24). owner.ts builds
 *  TRANSFER_WINDOW_MS from it and every sentence here says the hours from it, so the two can't disagree. A transfer
 *  already pending keeps the effective time it stored when it started. */
export const TRANSFER_WINDOW_HOURS = 48;
export const YOU_ARE_OWNER = "You're the App owner.";
/** The transfer dialog's plain paragraph (§2.6). */
export const transferExplainer = (email: string) =>
  `Ownership moves to ${email} automatically in ${TRANSFER_WINDOW_HOURS} hours. You can cancel until then. After that you lose all access and can't sign in.`;
export const transferScheduled = (effectiveAt: string) => `Transfer scheduled for ${formatEt(effectiveAt)}.`;
export const ownershipMoves = (to: string, effectiveAt: string) => `Ownership moves to ${to} at ${formatEt(effectiveAt)}.`;
/** The recipient's banner on every page (no buttons: only the owner can cancel, and there is nothing to accept). */
export const recipientBanner = (from: string, effectiveAt: string) =>
  `${from} is making you the App owner. This happens automatically at ${formatEt(effectiveAt)} unless they cancel.`;

/** Why the system cancelled a transfer, in words; null when a person cancelled it (the owner knows they did). */
export function systemCancelReason(t: Pick<TransferView, "cancelledBy" | "to">): string | null {
  if (t.cancelledBy === "system:recipient_ineligible")
    return `when the ${TRANSFER_WINDOW_HOURS} hours ended, ${t.to} was no longer a current Admin or Super admin with a signed-in .edu Google account.`;
  if (t.cancelledBy === "system:owner_changed") return "app ownership changed in the meantime (for example, a reset by the project owner).";
  if (t.cancelledBy === "system:break_glass") return "the project owner reset app ownership with the recovery procedure in the handoff guide.";
  return null;
}
/** "The transfer to <email> was cancelled: <reason>" for a transfer the system cancelled, else null. */
export function systemCancelledText(t: Pick<TransferView, "status" | "cancelledBy" | "to">): string | null {
  if (t.status !== "cancelled") return null;
  const why = systemCancelReason(t);
  return why ? `The transfer to ${t.to} was cancelled: ${why}` : null;
}

// ---------- the Access page ----------
/** Round 9: the role line for co-owners on the Access page (the meeting's words) and the number allowed. */
export const CO_OWNERS_ALLOWED = 2;
export const CO_OWNER_ROLE_LINE = "Co-owner — up to two super admins the App owner picks: everything the App owner can do except handing the app over.";
/** What the Access page asks before a super admin (or a co-owner) is demoted or removed; the server asks again with
 *  409 confirm_required if the page didn't (another tab, an older page). */
export const superAdminLossQuestion = (email: string, kind: "remove" | "demote", coOwner: boolean) =>
  `${email} is a super admin${coOwner ? " and a co-owner" : ""}. ${kind === "remove" ? "Removing them" : "Changing their role"} takes away managing access${coOwner ? " and the App owner's tools" : ""} at once, and is recorded in the Access log.`;
/** Round 10 (O1): what the Access page asks before someone is added as a super admin or a row is made one (one step,
 *  confirmed and logged; the server asks again with 409 confirm_required if the page didn't). */
export const superAdminGrantQuestion = (email: string) =>
  `${email} will manage this staff list, other super admins included, and everything an Admin does, at once. It is recorded in the Access log.`;
/** Round 10 (O2): the Access page's one line about the platform operator (owner decision 7: disclosed, never a row). */
export const OPERATOR_CONFIGURED_LINE = "A platform operator is configured (server setting).";
export const ownerLine = (email: string, since: string) => `App owner: ${email} (since ${formatEtDate(since)})`;
export const ownerPendingNote = (pendingTo: string, effectiveAt?: string | null) =>
  effectiveAt
    ? `Ownership moves to ${pendingTo} at ${formatEt(effectiveAt)} unless the App owner cancels. Until then their access can't be changed here.`
    : `Ownership moves to ${pendingTo} when the ${TRANSFER_WINDOW_HOURS}-hour waiting time ends, unless the App owner cancels. Until then their access can't be changed here.`;

/** What "Sign out everywhere" did, in words. */
export function signoutText(email: string, result: SignoutAnswer["result"]): { ok: boolean; text: string } {
  if (result === "revoked") return { ok: true, text: `${email} was signed out everywhere. Their access is unchanged; they can sign in again.` };
  if (result === "no user") return { ok: true, text: `${email} has never signed in, so there was nothing to sign out.` };
  return { ok: false, text: `Signing ${email} out everywhere didn't work. Try again in a minute.` };
}
export const signoutConfirmBody = (email: string) =>
  `Every browser where ${email} is signed in is signed out: their next click asks them to sign in again. Their access isn't changed, and they can sign in again right away. Use this for a lost or shared computer.`;

// ---------- the permanent delete ----------
/** "Deleted 1,200 of about 3,000…" while the delete runs in chunks. */
export const purgeProgress = (deleted: number, total: number) => `Deleted ${n(deleted)} of about ${n(Math.max(total, deleted))}…`;
export const purgeExplainer = (name: string) =>
  `This removes ${name}, its runs, versions, files and History for good. It can't be undone. A short purge record stays, and the hidden activity record is never deleted.`;
export const purgeDone = (name: string) => `${name} was deleted permanently.`;

// ---------- restoring a deleted term (round 9; super admins) ----------
const STATUS_WORD: Record<"open" | "final" | "archived", string> = { open: "open", final: "final", archived: "archived (read-only)" };
/** The Restore confirmation: what the term comes back as, and where its files go. `known` false: deleted before round 9,
 *  when the status before wasn't kept, so it comes back archived, its files in its Archived folder as for any archived
 *  term (archive.restoreTermArchives; round 9 review: this said All programs, which only an open or final term gets). */
export const restoreQuestion = (name: string, back: "open" | "final" | "archived", known: boolean) =>
  known
    ? `${name} comes back ${STATUS_WORD[back]}, as it was before it was deleted, with its runs, versions, History and files (back in their folders). History's audit log records it.`
    : `${name} was deleted before the app kept a term's earlier status, so it comes back archived (read-only), with its runs, versions and History; its files go into its Archived folder. History's audit log records it.`;
/** Round 9 review: a deleted term whose permanent delete has started (purge.ts keeps its count on the term until the
 *  last chunk) has lost records already, so it can't be restored: the server's 409 (store.restoreTerm), and History's
 *  words in place of its Restore button. */
export const RESTORE_PURGE_STARTED = "A permanent delete of this term has started, so it can't be restored. Delete permanently carries on where it stopped.";
export const PURGE_STARTED_LABEL = "Permanent delete started";
export const restoredNote = (name: string, status: string) =>
  `${name} is back${status === "open" || status === "final" || status === "archived" ? ` (${STATUS_WORD[status]})` : ""}. It shows on every page again.`;

// ---------- Settings › System ----------
/** The bootstrap variable's NAME, as a label only (its one reader is owner.ts; the owner-guards test allows the name here
 *  and in the Settings › System route, nowhere else). */
export const BOOTSTRAP_ENV_NAME = "BOOTSTRAP_OWNER_EMAIL";
/** The §2.2 reminder, word for word. */
export const BOOTSTRAP_REMINDER = `${BOOTSTRAP_ENV_NAME} is still set; it's ignored now. Remove it at handoff.`;

export type Tone = "ok" | "warn" | "bad" | "info";
/** One server setting as "set / missing / still set but ignored" (names only). */
export function envWords(name: string, state: EnvState): { words: string; tone: Tone } {
  if (name === BOOTSTRAP_ENV_NAME) return state === "missing" ? { words: "not set (only needed for the first sign-in)", tone: "ok" } : { words: "still set but ignored", tone: "warn" };
  if (state === "set") return { words: "set", tone: "ok" };
  if (state === "ignored") return name === "FIREBASE_STORAGE_BUCKET" || name === "FIREBASE_SERVICE_ACCOUNT" ? { words: "not used here", tone: "info" } : { words: "still set but ignored", tone: "warn" };
  return { words: "missing", tone: "bad" };
}

/** What a missing setting stops, in plain words (the two the app depends on most get their own sentence). */
export function envMissingReasons(env: Record<string, EnvState>): string[] {
  const out: string[] = [];
  if (env.AUDIT_HMAC_KEYS === "missing")
    out.push("AUDIT_HMAC_KEYS is missing, so the activity record can't be signed and every recorded action (changes, downloads, access changes) is refused. It's a one-time setup item in the handoff guide.");
  if (env.SETTINGS_KEY === "missing")
    out.push("SETTINGS_KEY is missing, so the model key can't be stored under Settings › Model key; Ask uses only the server's key, if one is set. It's a one-time setup item in the handoff guide.");
  for (const [name, state] of Object.entries(env)) {
    if (state !== "missing" || name === "AUDIT_HMAC_KEYS" || name === "SETTINGS_KEY" || name === BOOTSTRAP_ENV_NAME) continue;
    out.push(`${name} is missing. It's a one-time setup item in the handoff guide.`);
  }
  return out;
}

/** "Audit integrity: verified through #12,345 (Oct 21, 8:40 PM ET)" — the resting line, from the last checkpoint whose
 *  signature checks. A checkpoint that isn't signed by this server counts as no check at all (round 6.1 fix 2). */
export function integrityLine(chain: Pick<ChainStatusView, "lastVerifiedSeq" | "lastVerifiedAt" | "seq"> & Partial<Pick<ChainStatusView, "checkpoint">>): string {
  if (!chain.lastVerifiedSeq || !chain.lastVerifiedAt) {
    if (!chain.seq) return "Audit integrity: nothing recorded yet.";
    const why =
      chain.checkpoint === "bad"
        ? " The saved checkpoint was changed in the database after it was written, so the next check starts from the first entry."
        : chain.checkpoint === "unknown_key"
          ? " The saved checkpoint was signed with a key this server no longer has (AUDIT_HMAC_KEYS is missing an older key): add it back, or the next check starts from the first entry."
          : chain.checkpoint === "unsigned"
            ? " The saved checkpoint isn't signed by this server, so the next check starts from the first entry."
            : "";
    return `Audit integrity: not checked yet (${n(chain.seq)} entries so far). Press Check now.${why}`;
  }
  return `Audit integrity: verified through #${n(chain.lastVerifiedSeq)} (${formatEtShort(chain.lastVerifiedAt)})`;
}

/** The second resting line: when the whole record was last re-checked from the first entry (a check from the
 *  checkpoint only looks at new entries; every 7 days a press starts over from #1, 2,000 entries per press). */
export function fullWalkLine(chain: Pick<ChainStatusView, "lastFullAt" | "fullWalkSeq" | "seq">): string {
  const inProgress = chain.fullWalkSeq !== null && chain.fullWalkSeq !== undefined ? ` A re-check from the first entry is in progress: through #${n(chain.fullWalkSeq)} of #${n(chain.seq)} so far; press Check now to continue it.` : "";
  if (!chain.lastFullAt) return `Whole record re-checked from the first entry: not yet (the next Check now starts there).${inProgress}`;
  return `Whole record re-checked from the first entry: ${formatEtShort(chain.lastFullAt)} (done again every 7 days).${inProgress}`;
}

/** The answer of [Check now] as one status sentence; the problems come as their own sentences from the server. */
export function verifySentence(r: VerifyAnswer): string {
  const chainOk = r.chainOk ?? r.ok;
  if (!chainOk) {
    const count = r.problems.filter((p) => p.kind !== "checkpoint").length;
    return `Found ${count} problem${count === 1 ? "" : "s"} in the activity record (checked ${n(r.walked)} entr${r.walked === 1 ? "y" : "ies"} after #${n(r.from)}). Nothing was changed by this check.`;
  }
  const fromStart = r.full ? " from the first entry" : "";
  if (r.more) return `Verified through #${n(r.verifiedThrough)} of #${n(r.headSeq)} so far${fromStart}. Press Check now again to continue.`;
  if (r.fullDone) return `Audit integrity: verified through #${n(r.verifiedThrough)} (${formatEtShort(r.checkedAt)}), the whole record re-checked from the first entry.`;
  if (!r.walked) return `Audit integrity: verified through #${n(r.verifiedThrough)} (${formatEtShort(r.checkedAt)}). Nothing new since the last check.`;
  return `Audit integrity: verified through #${n(r.verifiedThrough)} (${formatEtShort(r.checkedAt)})`;
}

/** The tone of [Check now]'s notice: a problem in the entries is bad; an untrusted checkpoint alone is a warning
 *  (the entries were fine, and a fresh signed checkpoint replaced it). */
export const verifyTone = (r: VerifyAnswer): Tone => (!(r.chainOk ?? r.ok) ? "bad" : r.ok ? "ok" : "warn");

const mb = (bytes: number) => (bytes / 1_000_000).toLocaleString("en-US", { maximumFractionDigits: 1 });
/** Today's count, the flood caps and the estimated size, as three lines. */
export function chainLines(chain: ChainStatusView): { today: string; caps: string; size: string; capTone: Tone; sizeTone: Tone } {
  // the day is Eastern time (round 6.1 fix 5): the program office's day, not the database quota's Pacific day
  const today = `Activity record today (Eastern time, ${chain.day}): ${n(chain.dayCount)} entr${chain.dayCount === 1 ? "y" : "ies"}; ${n(chain.seq)} in all.`;
  const capParts: string[] = [];
  if (chain.globalCapReached) capParts.push("The app-wide daily limit is reached: until midnight Eastern time only the owner's sign-in, this check and Settings › System work.");
  if (chain.actorsAtCap) capParts.push(`${n(chain.actorsAtCap)} ${chain.actorsAtCap === 1 ? "person has" : "people have"} reached today's activity limit.`);
  if (chain.deniedToday) capParts.push(`${n(chain.deniedToday)} refused sign-in${chain.deniedToday === 1 ? "" : "s"} today.`);
  const caps = capParts.length ? capParts.join(" ") : "Daily limits: none reached today.";
  const size = `Estimated size: ${mb(chain.estimatedBytes)} MB of the 1 GB database${chain.sizeWarning ? ". Over 600 MB: tell the project owner; nothing is deleted automatically." : " (a warning shows at 600 MB)."}`;
  return { today, caps, size, capTone: chain.globalCapReached ? "bad" : chain.actorsAtCap ? "warn" : "ok", sizeTone: chain.sizeWarning ? "warn" : "ok" };
}

export const quotaLine = (at: string | null) =>
  at ? `Last "daily database limit" error this server saw: ${formatEt(at)}.` : `No "daily database limit" error since this server started.`;

/** A secret panel without SETTINGS_KEY on the server: why nothing can be saved, in plain words. */
export const settingsKeyMissing = (what: string, effect: string) =>
  `SETTINGS_KEY isn't set on the server, so ${what} can't be stored and ${effect}. It's a one-time setup item in the handoff guide.`;

/** "Saved Oct 21, 2026 by erin@… · fingerprint …a1b2" for a stored secret. */
export const savedLine = (s: { fp: string; updatedAt: string; updatedBy: string }) => `Saved ${formatEtDate(s.updatedAt)} by ${s.updatedBy} · fingerprint ${s.fp}`;

// ---------- the integrity alert (security T1.9; the App owner only) ----------
/** Where the owner looks: the System panel on Settings (the banner links to its anchor). */
export const SYSTEM_PLACE = "Settings › System";
/** The window event Settings › System sends after Check now, with the alert as the server answered it, so the banner on
 *  every page follows at once (it also asks the server whenever the app shell mounts). */
export const INTEGRITY_ALERT_EVENT = "scheduler:integrity-alert";
/** The banner's sentence before its link: "The activity record failed its integrity check on Oct 26, 2026." */
export const integrityBannerLead = (failedAt: string) => `The activity record failed its integrity check on ${formatEtDate(failedAt)}.`;
/** The whole banner as one line (the page links the place). */
export const integrityBanner = (failedAt: string) => `${integrityBannerLead(failedAt)} Open ${SYSTEM_PLACE}.`;
