// Live collaboration (round 5 §4). An open term page learns that someone else changed the schedule, or a change request
// moved, within a couple of seconds, and refetches THROUGH THE SERVER: the browser never reads schedule data from
// Firestore. It listens to one non-sensitive counter doc, term_live/{termId} (counters, a time, the head run and version
// ids, program codes; firestore.rules lets any active user get it, nothing else). Writers set it in the same
// transaction or batch as each change (store.liveBump).
//   - Relevant changes only: staff ("all") wake for every change; an advisor's tab wakes only when a counter of one of
//     its programs moved (a MAM edit never refetches a BIDA advisor's page).
//   - Coalesced: changes within 1.5 s make one refetch. While the tab is hidden the listener stays, the refetch waits
//     until it is shown again.
//   - The caller skips a refetch its own write already answered (the counter's head equals the version it holds).
//   - If the listener can't attach (rules not deployed yet, or no Firestore client), `onUnavailable` fires once: the
//     page shows "Live updates are off" and refetches on focus or when shown again (refetchOnFocus). Never a polling loop.
import { doc, onSnapshot, type DocumentSnapshot, type Firestore } from "firebase/firestore";
import { firebaseDb } from "./firebase";

export const LIVE_DEBOUNCE_MS = 1_500;
/** Focus-or-shown refetches closer together than this count once (a tab switch fires both events). */
export const LIVE_FOCUS_GAP_MS = 10_000;

export interface LiveCounter {
  seq: number;
  headRunId: string | null;
  headVersionId: string | null;
  programs: Record<string, number>;
  requests: number;
  /** PR 4a.1: moves when the workspace's room capacities change (rooms-store.ts) or a Room capacity workbook is saved (createDataset) */
  seats: number;
  /** PR 4b-1: moves when the term's room decisions change (room-decisions-store.ts) */
  decisions: number;
}

/** What moved since the last counter this tab acted on: the head schedule, change requests, or something else that
 *  touched the caller's programs (final or undo final, an archive). */
export interface LiveDiff {
  schedule: boolean;
  requests: boolean;
  /** PR 4a.1: the room capacities changed (the tab reads them again) */
  seats: boolean;
  /** PR 4b-1: the room decisions changed (an open Build page checks its rooms again) */
  decisions: boolean;
  other: boolean;
}

export const EMPTY_COUNTER: LiveCounter = { seq: 0, headRunId: null, headVersionId: null, programs: {}, requests: 0, seats: 0, decisions: 0 };

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** The counter doc as plain values (a missing doc is the empty counter: nothing has happened in this term yet). */
export function readCounter(data: Record<string, unknown> | undefined): LiveCounter {
  if (!data) return EMPTY_COUNTER;
  const programs: Record<string, number> = {};
  const raw = data.programs;
  if (raw && typeof raw === "object") for (const [k, v] of Object.entries(raw as Record<string, unknown>)) programs[k] = num(v);
  return {
    seq: num(data.seq),
    headRunId: typeof data.headRunId === "string" ? data.headRunId : null,
    headVersionId: typeof data.headVersionId === "string" ? data.headVersionId : null,
    programs,
    requests: num(data.requests),
    seats: num(data.seats),
    decisions: num(data.decisions),
  };
}

/** null when nothing relevant to `programs` ("all" for staff) moved between two counters. */
export function liveDiff(prev: LiveCounter, next: LiveCounter, programs: readonly string[] | "all"): LiveDiff | null {
  if (next.seq === prev.seq) return null;
  if (programs !== "all" && !programs.some((p) => (next.programs[p] ?? 0) !== (prev.programs[p] ?? 0))) return null;
  const schedule = next.headRunId !== prev.headRunId || next.headVersionId !== prev.headVersionId;
  const requests = next.requests !== prev.requests;
  const seats = next.seats !== prev.seats;
  const decisions = next.decisions !== prev.decisions;
  return { schedule, requests, seats, decisions, other: !schedule && !requests && !seats && !decisions };
}

const merge = (a: LiveDiff | null, b: LiveDiff): LiveDiff =>
  a
    ? { schedule: a.schedule || b.schedule, requests: a.requests || b.requests, seats: a.seats || b.seats, decisions: a.decisions || b.decisions, other: a.other || b.other }
    : b;

/** The timing half (pure, so node:test can drive it with fake timers and a fake document): coalesce relevant changes
 *  for LIVE_DEBOUNCE_MS, and hold them while the tab is hidden. */
export function createLiveGate(opts: {
  programs: readonly string[] | "all";
  onChange: (diff: LiveDiff, counter: LiveCounter) => void;
  isHidden: () => boolean;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}) {
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let acted: LiveCounter | null = null; // the counter the last refetch answered (or the baseline)
  let latest: LiveCounter | null = null;
  let pending: LiveDiff | null = null;
  let timer: unknown = null;
  const fire = () => {
    timer = null;
    if (!pending || !latest) return;
    if (opts.isHidden()) return; // shown() fires it
    const diff = pending;
    pending = null;
    acted = latest;
    opts.onChange(diff, latest);
  };
  return {
    /** A counter from the server (the first one is the baseline). */
    counter(next: LiveCounter) {
      latest = next;
      if (!acted) {
        acted = next;
        return;
      }
      const d = liveDiff(acted, next, opts.programs);
      if (!d) return;
      pending = merge(pending, d);
      if (timer === null) timer = setTimer(fire, LIVE_DEBOUNCE_MS);
    },
    /** The tab is visible again: a change that arrived while hidden refetches now. */
    shown() {
      if (pending && timer === null) fire();
    },
    stop() {
      if (timer !== null) clearTimer(timer);
      timer = null;
      pending = null;
    },
  };
}

/**
 * Listen to term_live/{termId}. `onChange` gets what moved and the counter (its head ids say which version to load);
 * `onUnavailable` fires once when the listener can't attach or stops with an error. Answers from the local cache are
 * skipped (only the server's count). Returns the stop.
 */
export function watchTermLive(
  termId: string,
  programs: readonly string[] | "all",
  onChange: (diff: LiveDiff, counter: LiveCounter) => void,
  onUnavailable: () => void,
  db?: Firestore,
): () => void {
  const gate = createLiveGate({ programs, onChange, isHidden: () => typeof document !== "undefined" && document.visibilityState === "hidden" });
  const onVisibility = () => {
    if (document.visibilityState !== "hidden") gate.shown();
  };
  let unsub: () => void = () => undefined;
  let failed = false;
  const fail = () => {
    if (failed) return;
    failed = true;
    onUnavailable();
  };
  try {
    unsub = onSnapshot(
      doc(db ?? firebaseDb(), "term_live", termId),
      { includeMetadataChanges: true },
      (snap: DocumentSnapshot) => {
        if (snap.metadata.fromCache) return;
        gate.counter(readCounter(snap.data()));
      },
      fail,
    );
  } catch {
    fail();
  }
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
  return () => {
    unsub();
    gate.stop();
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
  };
}

/** The fallback while live updates are off: refetch when the window gets focus or the tab is shown again (at most once
 *  per LIVE_FOCUS_GAP_MS). No timer: nothing happens while the person isn't looking. */
export function refetchOnFocus(refetch: () => void): () => void {
  let last = -Infinity;
  const go = () => {
    if (document.visibilityState === "hidden" || Date.now() - last < LIVE_FOCUS_GAP_MS) return;
    last = Date.now();
    refetch();
  };
  window.addEventListener("focus", go);
  document.addEventListener("visibilitychange", go);
  return () => {
    window.removeEventListener("focus", go);
    document.removeEventListener("visibilitychange", go);
  };
}
