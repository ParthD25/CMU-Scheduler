// Server only (security T1.9; SOC 2-style CC7.2 / CC7.3). Settings › System's Check now (POST /api/owner/audit/verify,
// whose route only checks the owner) and the App owner's alert when it finds a problem. The weekly walk of the whole
// record is part of Check now (audit-chain.verifyChain starts a press from the first entry every 7 days), so this one
// path covers both; nothing runs on a schedule.
//   - The alert is one server-only doc, system/audit_alert (the rules deny every browser, the owner included; only the
//     owner-only GET /api/owner/audit/alert reads it, so nobody else learns of it). A check that finds any problem
//     opens it (or keeps it open); it stays open until a LATER check passes with a walk of the whole record that began
//     at or after the latest failure (`lastFullAt >= lastFailedAt`). While it is open, the press after one that found a
//     problem in the entries resuming after the checkpoint resumes there again (`pinned`; verifyChain's `pinned`), so it
//     reports the same entry and never answers "verified" for the entries before it while that one is still wrong. The
//     first press that passes there (the cause dealt with) unpins it; from then on a press walks from the first entry
//     when the last whole walk began before the failure (verifyChain's `fullWalkAfter`), so the owner's own presses
//     clear it; a walk in progress still continues where its marker says.
//   - It holds the failure's identity (a hash of the problems' kinds and entry numbers; the head's moving number is
//     left out, so pressing again doesn't make a "new" failure), when it opened and the latest failure. The alert is
//     the banner on every page (IntegrityBanner) and Settings › System; the app sends no email about it (owner decision,
//     2026-10-29: the app sends no email at all). An older doc's `mail` field is ignored.
//   - The alert commits with the check's own audit.verified entry (fail closed like every logged action).
//   - Cost: the alert doc read before the walk (1, every press); again inside the transaction only while the press can
//     change it (a problem found, or an alert open); ALERT_READS_MAX says it for the budget tests.
import { createHash } from "node:crypto";
import type { DocumentReference, Firestore } from "firebase-admin/firestore";
import { actorOf } from "./audit-actor";
import { appendAudit, chainKeys, problemSentence, signCheckpoint, VERIFY_DOC, verifyChain, type VerifyProblem } from "./audit-chain";
import { serverIso, serverNow } from "./clock";
import { adminDb, type SignedIn } from "./firebaseAdmin";
import type { IntegrityAlertView, VerifyAnswer } from "./types";

export const ALERT_DOC = "system/audit_alert";
/** The most Firestore reads the alert adds to one press: the doc before the walk, the doc again in the transaction. */
export const ALERT_READS_MAX = 2;

export type AlertSeverity = "chain" | "checkpoint";
export interface AlertDoc {
  open: boolean;
  failureId: string;
  /** The worst seen while open: a problem in the entries outranks an untrusted checkpoint. */
  severity: AlertSeverity;
  failedAt: string;
  lastFailedAt: string;
  problems: number;
  clearedAt: string | null;
  /** The latest check found a problem in the entries resuming after the checkpoint (not on a walk from the first
   *  entry), and no check has passed since: the next one resumes there again (verifyChain `pinned`). */
  pinned: boolean;
}

/** What one check found, as the alert needs it. `at` is the check's own time (the one verifyChain dated its walk with). */
export interface CheckOutcome {
  ok: boolean;
  chainOk: boolean;
  /** The walk started from the first entry (or continued such a walk), not after the checkpoint. */
  full: boolean;
  lastFullAt: string | null;
  problems: readonly Pick<VerifyProblem, "seq" | "kind" | "state">[];
  at: string;
}
export type AlertChange = "none" | "opened" | "still_open" | "cleared";

/** The failure's identity: the problems' kinds, entry numbers and checkpoint states, in any order. A "head" problem
 *  names the head's number, which moves with every press's own entry, so its number is left out. */
export function failureIdOf(problems: CheckOutcome["problems"]): string {
  const keys = problems.map((p) => `${p.kind}:${p.kind === "head" ? "" : p.seq}:${p.state ?? ""}`).sort();
  return createHash("sha256").update(keys.join("\n")).digest("hex").slice(0, 16);
}

const iso = (v: unknown): string | null => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : null);

/** The stored doc, or null when there is none or it doesn't have the shape (a hand-edited doc opens nothing). */
export function parseAlert(data: unknown): AlertDoc | null {
  const d = data && typeof data === "object" ? (data as Record<string, unknown>) : null;
  const failedAt = iso(d?.failedAt);
  const lastFailedAt = iso(d?.lastFailedAt);
  if (!d || typeof d.failureId !== "string" || !failedAt || !lastFailedAt) return null;
  return {
    open: d.open === true,
    failureId: d.failureId,
    severity: d.severity === "checkpoint" ? "checkpoint" : "chain",
    failedAt,
    lastFailedAt,
    problems: typeof d.problems === "number" && Number.isSafeInteger(d.problems) ? d.problems : 0,
    clearedAt: iso(d.clearedAt),
    pinned: d.pinned === true,
  };
}

/**
 * The alert after one check (pure). Answers the doc to store (null: no write) and what happened, for the check's
 * audit.verified entry.
 *   - A problem: open (keeping when it opened and the worst severity so far) or still open. Pinned when the problem is
 *     in the entries and the walk resumed after the checkpoint: nothing is stored over it, so the next press resuming
 *     there walks the same entries again (a walk from the first entry would answer "verified" for the ones before it,
 *     press after press, while this one is still wrong).
 *   - No problem: clear an open alert only when the last walk of the whole record began at or after the latest failure;
 *     otherwise unpin it (the walk where the failure was found passed) and nothing else changes (the next press walks
 *     from the first entry: fullWalkAfter).
 */
export function nextAlert(prev: AlertDoc | null, o: CheckOutcome): { doc: AlertDoc | null; change: AlertChange } {
  if (o.ok) {
    if (prev?.open && o.lastFullAt && o.lastFullAt >= prev.lastFailedAt) return { doc: { ...prev, open: false, pinned: false, clearedAt: o.at }, change: "cleared" };
    if (prev?.open && prev.pinned) return { doc: { ...prev, pinned: false }, change: "none" };
    return { doc: null, change: "none" };
  }
  const failureId = failureIdOf(o.problems);
  const found: AlertSeverity = o.chainOk ? "checkpoint" : "chain";
  const open = prev?.open === true ? prev : null; // a closed alert belongs to an earlier failure
  const severity: AlertSeverity = open?.severity === "chain" ? "chain" : found;
  return {
    doc: { open: true, failureId, severity, failedAt: open?.failedAt ?? o.at, lastFailedAt: o.at, problems: o.problems.length, clearedAt: null, pinned: !o.chainOk && !o.full },
    change: open ? "still_open" : "opened",
  };
}

/** What the owner's banner and Settings › System see: times and counts, nothing else. */
export function alertViewOf(doc: AlertDoc | null): IntegrityAlertView {
  if (!doc) return { open: false, failedAt: null, lastFailedAt: null, clearedAt: null, problems: 0, severity: null };
  return { open: doc.open, failedAt: doc.failedAt, lastFailedAt: doc.lastFailedAt, clearedAt: doc.clearedAt, problems: doc.problems, severity: doc.severity };
}

const alertRef = (db: Firestore) => db.doc(ALERT_DOC) as DocumentReference;

/** GET /api/owner/audit/alert (the route has checked the owner): 1 read. */
export async function integrityAlert(db: Firestore = adminDb()): Promise<IntegrityAlertView> {
  return alertViewOf(parseAlert((await alertRef(db).get()).data()));
}

/**
 * Check now for the App owner or a co-owner (round 9; the route has checked them): walk (audit-chain.verifyChain, at most 2,000 entries), then
 * in ONE transaction the audit.verified entry (with what the alert did), the signed checkpoint over a clean walk and the
 * alert. Answers counts and plain sentences only.
 */
export async function checkNow(user: SignedIn & { role: "superadmin" }): Promise<VerifyAnswer> {
  const db = adminDb();
  const keys = chainKeys();
  const now = serverNow();
  const at = new Date(now).toISOString();
  const before = parseAlert((await alertRef(db).get()).data());
  const open = before?.open ? before : null;
  const result = await verifyChain(db, keys, { by: user.email, now, fullWalkAfter: open?.lastFailedAt ?? null, pinned: open?.pinned === true });
  const outcome: CheckOutcome = { ok: result.ok, chainOk: result.chainOk, full: result.full, lastFullAt: result.lastFullAt, problems: result.problems, at };
  let step: ReturnType<typeof nextAlert> = { doc: null, change: "none" };
  let after = before;
  await db.runTransaction(async (tx) => {
    // re-read only when this press can change the alert, so a quiet press costs nothing more here; the read puts the
    // doc in this transaction's read set, so of two presses at once only one can change the alert (the other re-runs)
    const current = !result.ok || before?.open ? parseAlert((await tx.get(alertRef(db))).data()) : before;
    step = nextAlert(current, outcome);
    after = step.doc ?? current;
    await appendAudit(tx, actorOf(user), {
      type: "audit.verified",
      details: {
        ok: result.ok,
        chainOk: result.chainOk,
        checkpoint: result.checkpoint,
        full: result.full,
        fullDone: result.fullDone,
        from: result.from,
        verifiedThrough: result.verifiedThrough,
        walked: result.walked,
        problems: result.problems.length,
        more: result.more,
        // the checkpoint this check writes (same transaction): a later walk that passes this entry while holding an
        // older checkpoint knows that one was put back from an earlier copy
        storedSeq: result.next && keys ? result.next.seq : null,
        // security T1.9: what this check did to the owner's alert ("none" | "opened" | "still_open" | "cleared")
        alert: step.change,
      },
    });
    if (result.next && keys) tx.set(db.doc(VERIFY_DOC), signCheckpoint(result.next, keys));
    if (step.doc) tx.set(alertRef(db), step.doc);
  });
  return {
    ok: result.ok,
    chainOk: result.chainOk,
    verifiedThrough: result.verifiedThrough,
    from: result.from,
    walked: result.walked,
    more: result.more,
    headSeq: result.headSeq,
    checkedAt: serverIso(),
    checkpoint: result.checkpoint,
    full: result.full,
    fullDone: result.fullDone,
    lastFullAt: result.lastFullAt,
    problems: result.problems.map((p) => ({ ...p, text: problemSentence(p) })),
    alert: alertViewOf(after),
  };
}
