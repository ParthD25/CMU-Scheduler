// Real-time access lock (round 4b, B1). An open tab learns within a second that its access row was deleted or its role
// or end date changed, and reaches an advisor's end date without any read. The server still decides: every trigger
// only runs the caller's lite access check (GET /api/me?lite=1, which applies roles.roleFor), and that check locks,
// signs out or carries on.
//   1. A Firestore listener on access/{own email}, the one document the rules let a browser get (firestore.rules).
//      Cost: one read when it attaches, then one per change. If it can't attach (rules not deployed yet), 3 remains.
//   2. A local timer to the end date. No reads.
//   3. The fallback: the lite check every 5 minutes while the tab is visible (paused while hidden), and at once when
//      the tab is shown again or the window gets focus.
//   4. Round 6 §2.4, the App owner's tab only: a listener on system/owner (the rules let only the owner's uid get it), and
//      a one-shot timer at a pending transfer's effective time. Both only trigger the lite check, which runs a due
//      completion on the server and locks the old owner's tab.
import { doc, onSnapshot, type DocumentSnapshot, type Firestore } from "firebase/firestore";
import { dueDelayMs } from "./countdown";
import { firebaseDb } from "./firebase";
import { expiresAtOf } from "./roles";

export const ACCESS_POLL_MS = 5 * 60_000;
/** Shown-or-focused checks closer together than this count once (a tab switch fires both events). */
export const ACCESS_FOCUS_GAP_MS = 10_000;
/** setTimeout's limit (about 24.8 days); a later end date re-arms. */
export const MAX_TIMEOUT_MS = 2 ** 31 - 1;

type Stop = () => void;
/** What woke the check: the access row changed, the end date passed, or the fallback poll / tab shown again; round 6:
 *  the owner doc changed or its listener failed, a pending transfer's effective time passed, or the one confirming
 *  retry after a check that got no answer. */
export type AccessTrigger = "row" | "expiry" | "poll" | "owner" | "transfer" | "retry";

/** 2026-11-19 (review of #142): a check that a listener woke (the access row or the owner doc changed) asks the server
 *  to read the row itself (GET /api/me?lite=1&changed=1). A plain lite check can be answered from a server instance's
 *  one-minute memory of the row, and the listener's baseline has already moved on, so a narrowed permission (download
 *  off, an advisor's programs, terms or end date, co-owner cleared) stayed in the open tab until the 5-minute poll. The
 *  poll, the timers and the retry keep the plain check, unless a woken check is still owed its answer (below). */
export const sawChange = (why: AccessTrigger): boolean => why === "row" || why === "owner";

/** Review of #157: a listener-woken check that got no answer (a 503, no network) is still owed. The listener's
 *  baseline has moved on, so nothing would ask with the flag again, and the retry or the next poll could be answered
 *  from an instance's memory of the row from before the change. `begin` says whether this check sends changed=1 (a
 *  listener woke it, or an earlier woken check has no answer yet) and gives a mark. `done(mark)` after an answer
 *  settles every woken check up to that mark, so a check woken while another was in flight stays owed. */
export function createChangeOwed() {
  let woken = 0; // listener-woken checks so far
  let answered = 0; // the newest of them a check has an answer for
  return {
    begin(saw: boolean): { changed: boolean; mark: number } {
      if (saw) woken++;
      return { changed: woken > answered, mark: woken };
    },
    done(mark: number) {
      if (mark > answered) answered = mark;
    },
  };
}

const sortedList = (v: unknown) => (Array.isArray(v) ? v.map(String).sort().join(",") : "");

/** What a change of the row means here: it is gone (or new), or its role, end date, scope, sharing permissions or
 *  co-owner flag differ. Scope counts because Extend's "newest term only" narrows the terms without touching the role or the date;
 *  `scopeChangedAt` is stamped on newest-term-only rows when a term of their workspace is created, archived or deleted,
 *  and (round 10, A8) on rows with `autoPublished` when a run of their workspace is marked final or taken back.
 *  `access` and `download` (round 5) turn edit controls and downloads on or off in the open tab.
 *  `coOwner` (review of #157) is set or cleared with no sign-out, and the owner-only pages in the tab follow it. */
export function rowKey(snap: Pick<DocumentSnapshot, "exists" | "get">): string {
  if (!snap.exists()) return "missing";
  return [
    String(snap.get("role")),
    expiresAtOf(snap.get("expiresAt")) ?? "",
    sortedList(snap.get("programs")),
    sortedList(snap.get("terms")),
    snap.get("newestTermOnly") === true ? "newest" : "",
    snap.get("autoPublished") === true ? "auto" : "", // round 10 (A6): every term once it's final, on or off
    expiresAtOf(snap.get("scopeChangedAt")) ?? "",
    String(snap.get("access") ?? ""),
    String(snap.get("download") ?? ""),
    snap.get("coOwner") === true ? "co" : "",
  ].join("|");
}

/**
 * Calls onChange when the row is deleted or created, or its role, end date or scope changes. The server's first answer is
 * the baseline; only when the row is already missing then does it count as a change too (it may have been removed
 * between the page's access check and this listener attaching): one lite check, which the App owner (round 6: no row at
 * all) simply passes. Answers from the local cache are skipped (only the server's count). A listener error
 * (rules not deployed yet, signed out) ends the listener quietly; the fallback poll is still running.
 */
export function watchAccessRow(db: Firestore, email: string, onChange: () => void): Stop {
  let baseline: string | null = null;
  return onSnapshot(
    doc(db, "access", email.toLowerCase()),
    { includeMetadataChanges: true },
    (snap) => {
      if (snap.metadata.fromCache) return;
      const key = rowKey(snap);
      if (baseline === null ? key === "missing" : key !== baseline) onChange();
      baseline = key;
    },
    () => undefined,
  );
}

/** Calls onChange once, a second after `expiresAt` by the SERVER's clock (so the server agrees the date passed;
 *  `offsetMs` = server − browser, from /api/me, as watchDeadline). Round 6 §9.37, measured in the browser: on the
 *  browser's own clock a tab 2 h fast fired 2 h early (the server said "still valid") and then kept showing data past the
 *  real end date until its next 5-minute check. Nothing without a date. */
export function watchExpiry(expiresAt: string | null | undefined, onChange: () => void, offsetMs = 0): Stop {
  const at = expiresAtOf(expiresAt);
  if (at === null) return () => undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    const wait = at + 1_000 - (Date.now() + offsetMs);
    timer = setTimeout(wait > MAX_TIMEOUT_MS ? arm : onChange, Math.min(wait, MAX_TIMEOUT_MS));
  };
  arm();
  return () => clearTimeout(timer);
}

/** The fallback poll: onChange every 5 minutes while the tab is visible, and when it is shown again or focused. */
export function pollAccess(onChange: () => void): Stop {
  let tick: ReturnType<typeof setInterval> | undefined;
  let last = -Infinity;
  const start = () => {
    clearInterval(tick);
    tick = setInterval(onChange, ACCESS_POLL_MS);
  };
  const checkNow = () => {
    if (Date.now() - last < ACCESS_FOCUS_GAP_MS) return;
    last = Date.now();
    onChange();
  };
  const onVisibility = () => {
    if (document.visibilityState === "hidden") {
      clearInterval(tick);
      return;
    }
    checkNow();
    start();
  };
  window.addEventListener("focus", checkNow);
  document.addEventListener("visibilitychange", onVisibility);
  if (document.visibilityState !== "hidden") start();
  return () => {
    clearInterval(tick);
    window.removeEventListener("focus", checkNow);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}

// ---------- round 6 §2.4: the App owner's tab ----------
/** One answer of the owner-doc listener, as the watcher needs it (the app maps Firestore's snapshot to this). */
export interface OwnerSnap {
  fromCache: boolean;
  exists: boolean;
  data: Record<string, unknown> | undefined;
}
/** Attach a listener: `next` for each answer, `error` once if it fails (Firestore then ends the listener). Returns the
 *  stop. The app passes Firestore's onSnapshot on system/owner; a test passes a fake. */
export type OwnerDocSubscribe = (next: (snap: OwnerSnap) => void, error: (err: unknown) => void) => Stop;

/** What a change of the owner doc means here: who owns it (uid, email), its generation (every initiate, cancel and
 *  completion moves it) and the pending transfer. */
function ownerKey(snap: OwnerSnap, uid: string): string {
  if (!snap.exists) return "missing";
  const d = snap.data ?? {};
  return [d.uid === uid ? "mine" : "other", String(d.email ?? ""), String(d.gen ?? ""), String(d.transferId ?? "")].join("|");
}

/**
 * Calls onChange when the owner doc changes after the server's first answer (the baseline), and when the listener
 * FAILS: once the uid on the doc is someone else's, the rules deny the read and the SDK reports permission-denied, which
 * is exactly the moment the old owner's tab must check (unlike watchAccessRow, an error is never swallowed here). A
 * first answer that is already not this person's also counts. Answers from the local cache are skipped. Only the
 * first error counts (the listener is over after it).
 */
export function createOwnerDocWatcher(subscribe: OwnerDocSubscribe, uid: string, onChange: () => void): Stop {
  let baseline: string | null = null;
  let over = false;
  const stop = subscribe(
    (snap) => {
      if (over || snap.fromCache) return;
      const key = ownerKey(snap, uid);
      if (baseline === null ? !key.startsWith("mine|") : key !== baseline) onChange();
      baseline = key;
    },
    () => {
      if (over) return;
      over = true;
      onChange();
    },
  );
  return () => {
    over = true;
    stop();
  };
}

/** The owner's listener on system/owner (1 read when it attaches, 1 per change). No Firestore client: nothing (the
 *  fallback poll and the transfer timer still run). `subscribe` is the test seam. */
export function watchOwnerDoc(uid: string, onChange: () => void, subscribe?: OwnerDocSubscribe): Stop {
  let sub = subscribe;
  if (!sub) {
    let db: Firestore;
    try {
      db = firebaseDb();
    } catch {
      return () => undefined;
    }
    sub = (next, error) =>
      onSnapshot(
        doc(db, "system", "owner"),
        { includeMetadataChanges: true },
        (snap) => next({ fromCache: snap.metadata.fromCache, exists: snap.exists(), data: snap.data() }),
        error,
      );
  }
  return createOwnerDocWatcher(sub, uid, onChange);
}

/** Calls onDue once, a second (plus `lagMs`: the recipient's RECIPIENT_LAG_MS) after `effectiveAt` by the SERVER's
 *  clock (`offsetMs` = server − browser, from /api/me), re-arming past setTimeout's limit like watchExpiry. Display and trigger only: onDue just runs the lite check (which
 *  completes the transfer on the server); the server refuses the old owner from `effectiveAt` on whatever this says. */
export function watchDeadline(effectiveAt: string | null | undefined, offsetMs: number, onDue: () => void, lagMs = 0): Stop {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    const wait = dueDelayMs(effectiveAt, offsetMs, Date.now(), lagMs);
    if (wait === null) return;
    timer = setTimeout(wait > MAX_TIMEOUT_MS ? arm : onDue, Math.min(wait, MAX_TIMEOUT_MS));
  };
  arm();
  return () => clearTimeout(timer);
}

/** The row listener and the fallback poll for the signed-in person (an advisor's end date is watchExpiry, armed apart so
 *  an Extend re-arms the timer without re-attaching the listener). Returns the stop. */
export function watchAccess(email: string, onChange: (why: AccessTrigger) => void): Stop {
  let row: Stop = () => undefined;
  try {
    row = watchAccessRow(firebaseDb(), email, () => onChange("row"));
  } catch {
    // no Firestore client (misconfigured): the poll still runs
  }
  const poll = pollAccess(() => onChange("poll"));
  return () => {
    row();
    poll();
  };
}
