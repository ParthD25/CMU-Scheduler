// Per-user Ask quota. 60 requests / hour for staff (ASK_RATE_PER_HOUR), fewer for advisors (the caller passes the
// limit), persisted in Firestore.

import { adminDb } from "./firebaseAdmin";
import { allowAskHits, ASK_RATE_PER_HOUR } from "./assistant-limits";
import { isAskProvider, type AskProvider } from "./ask-providers";
import { serverNow } from "./clock";
import type { AskFailureReason } from "./types";

export async function consumeAskQuota(
  email: string,
  now = Date.now(),
  limit = ASK_RATE_PER_HOUR,
): Promise<{ ok: true } | { ok: false; retryAfterSec: number }> {
  return consumeQuota("ask_rate", email, now, limit);
}

/** Issue #106: the browser model's answer to an offer is the same question, not a new one. The offer's prompt hash is
 *  kept on the person's ask_rate row; the one answer that brings it back is not charged again. A forged or stale
 *  answer carries another hash and is charged like any question.
 *  2026-11-09: with it, why Anthropic couldn't answer (a reason code and the HTTP status, never a message), so the
 *  owner's Logs are written once the backup has answered or failed (route.ts), with how Ask carried on. 2026-11-14
 *  (re-review): and whose key that was (the provider; null when no key was asked), for Settings › System.
 *  2026-11-19 (review of #137): the row keeps the newest LOCAL_OFFERS_MAX pending offers (`localOffers`, one a prompt
 *  hash, the newest last), each for LOCAL_OFFER_MS. It kept one, and a newer one replaced it: a question asked in a
 *  second tab took the first tab's offer away, so the first tab's answer was charged as a new question and its Logs
 *  entry was never written. */
export interface LocalOfferWhy {
  reason: AskFailureReason;
  status: number | null;
  provider: AskProvider | null;
}
/** How many pending offers a person's row keeps (a tab each, in practice). */
export const LOCAL_OFFERS_MAX = 3;
/** How long an offer waits for its answer: the quota's own hour. One tab on a computer holds the backup at a time
 *  (local-model.ts), and keeps it for 5 minutes after its Ask drawer closes, so a second tab's answer can come well
 *  after its offer. It waited 5 minutes, and that late answer was charged again and its Logs entry never written.
 *  The longer wait gives nothing away: an offer is only made on a charged question, and the row keeps 3 at most. */
export const LOCAL_OFFER_MS = 60 * 60_000;
interface PendingOffer {
  promptHash: string;
  why: Partial<LocalOfferWhy> | null;
  at: number;
  scope?: string;
}
/** The row's offers still waiting at `now`, oldest first (anything malformed or past its time is left out). */
const pendingOffers = (raw: unknown, now: number): PendingOffer[] =>
  (Array.isArray(raw) ? (raw as (Partial<PendingOffer> | null)[]) : []).filter((o): o is PendingOffer => typeof o?.promptHash === "string" && typeof o.at === "number" && now - o.at < LOCAL_OFFER_MS);

export async function rememberLocalOffer(email: string, promptHash: string, why: LocalOfferWhy | null = null, now = serverNow(), scope?: string): Promise<void> {
  const ref = adminDb().collection("ask_rate").doc(email);
  await adminDb().runTransaction(async (tx) => {
    // the same prompt offered again (the question asked twice) is one offer, the newer
    const kept = pendingOffers((await tx.get(ref)).get("localOffers"), now).filter((o) => o.promptHash !== promptHash || o.scope !== scope);
    tx.set(ref, { localOffers: [...kept, { promptHash, why, at: now, ...(scope ? { scope } : {}) }].slice(-LOCAL_OFFERS_MAX) }, { merge: true });
  });
}
/** The pending offer's why (and that offer used up) when this answer is the one to it; null otherwise. A pending offer
 *  from before 2026-11-09 has no why: "other". An offer the build before 2026-11-19's made is in the row's single
 *  `localOffer` / `localOfferWhy`: still read here, so its answer is taken after the deploy (this build never writes
 *  them; drop the read in the next release). */
export async function spendLocalOffer(email: string, promptHash: string, now = serverNow(), scope?: string, exact = false): Promise<(LocalOfferWhy & { scope?: string }) | null> {
  const ref = adminDb().collection("ask_rate").doc(email);
  return adminDb().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const pending = pendingOffers(snap.get("localOffers"), now);
    const mine = pending.find((o) => o.promptHash === promptHash && o.scope === scope)
      ?? (exact ? undefined : pending.find((o) => o.promptHash === promptHash && o.scope === undefined));
    const older = !exact && !mine && snap.get("localOffer") === promptHash;
    if (!mine && !older) return null;
    if (mine) tx.set(ref, { localOffers: pending.filter((o) => o !== mine) }, { merge: true });
    else tx.set(ref, { localOffer: null, localOfferWhy: null }, { merge: true });
    const why = (mine ? mine.why : snap.get("localOfferWhy")) as Partial<LocalOfferWhy> | null | undefined;
    return { reason: why?.reason ?? "other", status: typeof why?.status === "number" ? why.status : null, provider: isAskProvider(why?.provider) ? why.provider : null,
      ...(mine?.scope ? { scope: mine.scope } : {}) };
  });
}

/** One hit against a per-person hourly limit kept in Firestore (`{collection}/{email}`), so it holds across server
 *  instances: Ask questions (`ask_rate`), advisor change requests and withdrawals (`advisor_request_rate`), direct
 *  edits and reverts (`edit_rate`, round 5: advisors and changes applied from Ask) and advisor workbook downloads
 *  (`advisor_download_rate`). A refused hit writes nothing (round 5): a client hammering a limit costs one read a try. */
export async function consumeQuota(
  collection: "ask_rate" | "advisor_request_rate" | "edit_rate" | "advisor_download_rate",
  email: string,
  now = Date.now(),
  limit = ASK_RATE_PER_HOUR,
): Promise<{ ok: true } | { ok: false; retryAfterSec: number }> {
  const ref = adminDb().collection(collection).doc(email);
  return adminDb().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const raw = snap.get("hits");
    const hits = Array.isArray(raw) ? raw.filter((n): n is number => typeof n === "number") : [];
    const result = allowAskHits(hits, now, limit);
    if (!result.ok) return { ok: false as const, retryAfterSec: result.retryAfterSec };
    tx.set(ref, { hits: result.next, updatedAt: now }, { merge: true });
    return { ok: true as const };
  });
}
