// Server only (round 6 §4.1). The in-app permanent delete of a soft-deleted term: History › Deleted terms ›
// [Delete permanently] (App owner, a fresh sign-in, the term's name typed exactly). It replaces scripts/purge-term.mjs
// for normal use (the script stays for a developer with Admin SDK access, and writes no chain entry).
//   - What goes: everything under terms/{t} (datasets, runs with their versions, audit, audit_client, audit_advisor,
//     change_requests, choices, choice_decisions, sheet_answers, advisor_days and scheduling_clarifications), then
//     term_live/{t}, then the term doc itself, last.
//   - What stays: the workspace's archived files (archives/*, Files), the email log, and the chain. The chain is never
//     touched; the purge writes its own entries.
//   - Chunks: one call deletes at most PURGE_CHUNK (400) docs in ONE transaction, with one chain entry
//     (term.purge_progress, or term.purged on the call that deletes the term doc), and keeps a running count on the
//     term doc (`purge`). The browser calls again until `done`. A failed call commits nothing (all-or-nothing), so the
//     next one simply carries on: resumable, and the counts always add up.
//   - The final call writes purges/{t} {termName, deletedBy, deletedAt, purgedBy, purgedAt, docCount} and term.purged in
//     the same transaction as the term doc's delete; purges/{t} survives as the record that the term existed.
//   - Spark budget: at most PURGE_DAILY_MAX (4,000) deletes a day per term (Pacific days, like the quota), so a big
//     purge spreads over days instead of using up the 20,000 daily writes; the answer says when it continues.
import type { CollectionReference, DocumentSnapshot, Firestore, Timestamp } from "firebase-admin/firestore";
import { actorOf } from "./audit-actor";
import { appendAudit, pacificDay } from "./audit-chain";
import { serverNow, serverTimestamp } from "./clock";
import { adminDb, checkId, HttpError, type User } from "./firebaseAdmin";

export const PURGE_CHUNK = 400;
export const PURGE_DAILY_MAX = 4_000;
/** The term's subcollections, in the order they go ("runs": each run's versions, then the run). A guard test fails when
 *  code writes a term subcollection that isn't listed here. */
export const TERM_SUBCOLLECTIONS = [
  "datasets", "runs", "audit", "audit_client", "audit_advisor", "change_requests", "choices", "choice_decisions",
  "sheet_answers", "advisor_days", "scheduling_clarifications", "exemption_answers",
] as const;

export const NOT_DELETED = "Only a deleted term can be deleted permanently. Delete it under History first.";
export const nameMismatch = (name: string) => `The name doesn't match. Type the term's name exactly as shown to confirm: ${name}`;
export const CONCURRENT = "Another permanent delete of this term is running. Wait a moment and try again.";
export const ARCHIVES_KEPT =
  "The term's archived files under Files and its email log stay; delete files there if they should go too. The activity log keeps its record.";
export const DAILY_LIMIT = `Today's share of deletes for this term is used up (${PURGE_DAILY_MAX.toLocaleString("en-US")} records a day, to stay within the database's daily write limit). It continues after midnight Pacific.`;

// ---------- pure: what the next call deletes ----------
export interface PurgeListing {
  /** What is left under the term (and term_live/{t}), in delete order, as far as this call listed (≤ PURGE_CHUNK + 1). */
  paths: string[];
  /** True when the listing saw everything that is left (no query stopped at its limit). */
  complete: boolean;
}
export interface PurgePlan {
  /** Deleted by this call's transaction, in order (the term doc last, on the final call). */
  now: string[];
  /** This call deletes the term doc and writes purges/{t} and term.purged. */
  final: boolean;
  /** What this call saw left after its deletes, the term doc included; null when the listing stopped at its cap. */
  remaining: number | null;
}

/** The next chunk: everything (and the term doc) when it fits in `limit` and the listing saw it all, otherwise the
 *  first `limit` paths. */
export function planPurgeChunk(listing: PurgeListing, termPath: string, limit = PURGE_CHUNK): PurgePlan {
  if (limit < 1) return { now: [], final: false, remaining: listing.complete ? listing.paths.length + 1 : null };
  if (listing.complete && listing.paths.length + 1 <= limit) return { now: [...listing.paths, termPath], final: true, remaining: 0 };
  const now = listing.paths.slice(0, limit);
  return { now, final: false, remaining: listing.complete ? listing.paths.length - now.length + 1 : null };
}

// ---------- the term doc's running count ----------
export interface PurgeProgress {
  deleted: number;
  chunks: number;
  day: string;
  dayDeleted: number;
  by: string | null;
}
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
export function progressOf(snap: DocumentSnapshot): PurgeProgress {
  const p = (snap.get("purge") ?? {}) as Record<string, unknown>;
  return { deleted: num(p.deleted), chunks: num(p.chunks), day: typeof p.day === "string" ? p.day : "", dayDeleted: num(p.dayDeleted), by: typeof p.by === "string" ? p.by : null };
}

function checkPurgeable(snap: DocumentSnapshot, confirmName: unknown): void {
  if (snap.get("status") !== "deleted") throw new HttpError(409, NOT_DELETED);
  const name = String(snap.get("name") ?? "");
  if (typeof confirmName !== "string" || confirmName !== name) throw new HttpError(400, nameMismatch(name));
}

// ---------- the listing (reads: one per doc listed, at least one per query) ----------
export async function listRemaining(db: Firestore, termId: string, budget = PURGE_CHUNK + 1): Promise<PurgeListing> {
  const term = db.collection("terms").doc(termId);
  const paths: string[] = [];
  let complete = true;
  const left = () => budget - paths.length;
  /** Lists up to what the budget allows; false when the query may have stopped at its limit. */
  const take = async (col: CollectionReference): Promise<{ paths: string[]; all: boolean }> => {
    const n = left();
    if (n <= 0) return { paths: [], all: false };
    const snap = await col.select().limit(n).get();
    return { paths: snap.docs.map((d) => d.ref.path), all: snap.size < n };
  };
  for (const name of TERM_SUBCOLLECTIONS) {
    if (left() <= 0) {
      complete = false;
      break;
    }
    if (name === "runs") {
      const runs = await take(term.collection("runs"));
      if (!runs.all) complete = false;
      for (const runPath of runs.paths) {
        const versions = await take(db.doc(runPath).collection("versions"));
        paths.push(...versions.paths);
        if (!versions.all || left() <= 0) {
          complete = false; // the run waits until its versions are all gone
          break;
        }
        paths.push(runPath);
      }
      if (!complete) break;
      continue;
    }
    const got = await take(term.collection(name));
    paths.push(...got.paths);
    if (!got.all) {
      complete = false;
      break;
    }
  }
  if (complete) {
    if (left() <= 0) complete = false;
    else if ((await db.collection("term_live").doc(termId).get()).exists) paths.push(`term_live/${termId}`);
  }
  return { paths, complete };
}

// ---------- one call ----------
export interface PurgeAnswer {
  done: boolean;
  /** Docs deleted by this call (the term doc included on the final one). */
  deleted: number;
  /** What this call saw left afterwards (0 when done); null when it couldn't tell (more than one chunk left). */
  remaining: number | null;
  /** Docs deleted by every call so far, this one included (the purge record's docCount once done). */
  total: number;
  /** Plain words for the end: what stays. */
  note: string | null;
}

/**
 * Delete the next chunk of a soft-deleted term. The caller (the route) has checked the owner and the fresh sign-in.
 * Reads: the term doc, the listing (≈ one per doc deleted, + 1 per empty collection), then in the transaction the term
 * doc and the chain head. Writes: the deletes (≤ 400) + the term doc's count (or purges/{t}) + the chain's 2.
 */
export async function purgeTermChunk(user: User, termId: string, confirmName: unknown): Promise<PurgeAnswer> {
  checkId(termId, "term id");
  const db = adminDb();
  const termRef = db.collection("terms").doc(termId);
  const purgeRef = db.collection("purges").doc(termId);
  const snap = await termRef.get();
  if (!snap.exists) {
    // already gone: a repeated last call (its answer was lost) learns it finished; anything else is not found
    const record = await purgeRef.get();
    if (record.exists) return { done: true, deleted: 0, remaining: 0, total: num(record.get("docCount")), note: ARCHIVES_KEPT };
    throw new HttpError(404, "Term not found.");
  }
  checkPurgeable(snap, confirmName);
  const seen = progressOf(snap);
  const today = pacificDay(serverNow());
  const dayDeleted = seen.day === today ? seen.dayDeleted : 0;
  const dailyLeft = PURGE_DAILY_MAX - dayDeleted;
  if (dailyLeft <= 0) throw new HttpError(429, DAILY_LIMIT);
  const plan = planPurgeChunk(await listRemaining(db, termId), termRef.path, Math.min(PURGE_CHUNK, dailyLeft));
  const total = await db.runTransaction(async (tx) => {
    const t = await tx.get(termRef);
    if (!t.exists) throw new HttpError(409, CONCURRENT);
    checkPurgeable(t, confirmName);
    const prev = progressOf(t);
    // another call deleted a chunk since this one listed: its plan is stale (and a retried attempt lands here too)
    if (prev.chunks !== seen.chunks || prev.deleted !== seen.deleted) throw new HttpError(409, CONCURRENT);
    const total = prev.deleted + plan.now.length;
    const termName = String(t.get("name") ?? "");
    const deletedBy = (t.get("deletedBy") as string | null | undefined) ?? null;
    const deletedAt = (t.get("deletedAt") as Timestamp | null | undefined) ?? null;
    if (plan.final) {
      await appendAudit(tx, actorOf(user), {
        type: "term.purged",
        target: { termId },
        details: { termName, docCount: total, deletedBy, deletedAt: deletedAt?.toDate?.().toISOString() ?? null, chunks: prev.chunks + 1, archivesKept: true },
      });
    } else {
      await appendAudit(tx, actorOf(user), { type: "term.purge_progress", target: { termId }, details: { termName, deleted: plan.now.length, total, remaining: plan.remaining } });
    }
    for (const p of plan.now) tx.delete(db.doc(p));
    if (plan.final) {
      tx.set(purgeRef, { termName, deletedBy, deletedAt, purgedBy: user.email, purgedAt: serverTimestamp(), docCount: total });
    } else {
      tx.update(termRef, {
        purge: { deleted: total, chunks: prev.chunks + 1, day: today, dayDeleted: dayDeleted + plan.now.length, by: user.email, updatedAt: serverTimestamp() },
      });
    }
    return total;
  });
  return { done: plan.final, deleted: plan.now.length, remaining: plan.remaining, total, note: plan.final ? ARCHIVES_KEPT : null };
}
