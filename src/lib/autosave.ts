// Autosave (round 9, F6): one pure controller for every form that saves as you type (Build settings, unit targets,
// Export To/CC, Settings, room capacities). No React and no DOM, so node:test drives it with mock timers
// (autosave.test.mjs); src/lib/useAutosave.ts is the thin hook and src/components/SaveStatus.tsx the one status line.
//   - A change waits AUTOSAVE_DELAY_MS (1.2 s) after the last one, then saves; typing never sends a save per key.
//   - At most one save is in flight. A change while one runs queues exactly one follow-up, sent when it ends with the
//     newest value (last value wins); a second and third change in the meantime still make one follow-up, never three.
//   - A value deep-equal to the last one saved is never sent (a no-op save would still add an activity-log entry, and
//     each person has a daily limit of them).
//   - flush() saves now whatever is unsaved (the page is hidden or closed, the form unmounts); `keepalive` goes to the
//     save function so the request can outlive the tab. retry() is "Try again" after a failed save.
//   - settle() (round 9 review) saves now too, and its promise ends once nothing is unsaved or in flight, so a step that
//     reads the saved value next (a build reading the unit targets) waits for it; it rejects when that save fails.
// Values are read, never changed: pass a fresh object for each change (React state is).

export const AUTOSAVE_DELAY_MS = 1_200;

/** idle: nothing to say (no save yet, or an edit waiting for its 1.2 s) · saving: a save is in flight · saved: what is
 *  on screen is what was saved · error: the last save failed and the edit is still unsaved. */
export type AutosaveStatus = "idle" | "saving" | "saved" | "error";
export interface AutosaveState {
  status: AutosaveStatus;
  /** The failed save's message (status "error"), else null. */
  error: string | null;
}
export const AUTOSAVE_IDLE: AutosaveState = { status: "idle", error: null };

export interface SaveOptions {
  /** The save is sent as the page is hidden or closed: a save function that can (src/lib/api.ts writes take
   *  RequestOptions) asks fetch for keepalive. One that can't just saves. */
  keepalive?: boolean;
}
export type SaveFn<T> = (value: T, opts: SaveOptions) => Promise<unknown>;

/** The words SaveStatus shows for each status (the error line adds a "Try again" button after a " · "). */
export const SAVE_STATUS_TEXT: Record<AutosaveStatus, string> = {
  idle: "",
  saving: "Saving…",
  saved: "Saved",
  error: "Couldn't save",
};

/** Deep equality for the JSON a save sends: plain objects (key order ignored, an undefined property the same as a
 *  missing one, as JSON.stringify drops it), arrays in order, and primitives (NaN equals NaN). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const keys = (r: Record<string, unknown>) => Object.keys(r).filter((k) => r[k] !== undefined);
  const ka = keys(ra);
  return ka.length === keys(rb).length && ka.every((k) => Object.hasOwn(rb, k) && sameValue(ra[k], rb[k]));
}

export interface AutosaveOptions<T> {
  /** What is saved already (the value the form loaded with): the first change is compared with it. */
  initial: T;
  save: SaveFn<T>;
  /** Called when the status or the error message changes (never after dispose()). */
  onState?: (state: AutosaveState) => void;
  delayMs?: number;
  equal?: (a: T, b: T) => boolean;
}

export interface Autosave<T> {
  /** The form's newest value: saved AUTOSAVE_DELAY_MS after the last change, unless it is what was saved. */
  change(value: T): void;
  /** Save now whatever is unsaved (the wait is skipped); with a save in flight, its follow-up carries `opts` and goes
   *  out when that save ends (one in flight holds even as the page closes: an older save must never land last). */
  flush(opts?: SaveOptions): void;
  /** Save now whatever is unsaved, and resolve once nothing is unsaved or in flight; reject with the save's error. */
  settle(): Promise<void>;
  /** "Try again": save the newest value now. */
  retry(): void;
  /** Stop the timer and the reports. A save in flight, and the follow-up it queued, still go out (flush() first to
   *  send an edit still waiting for its 1.2 s). Changes after this are ignored. */
  dispose(): void;
  readonly state: AutosaveState;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err)) || "The save failed.";

export function createAutosave<T>(o: AutosaveOptions<T>): Autosave<T> {
  const delay = o.delayMs ?? AUTOSAVE_DELAY_MS;
  const equal = o.equal ?? sameValue;
  let saved = o.initial; // what the server holds, as far as this form knows
  let latest = o.initial; // what the form shows
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let queued: SaveOptions | null = null; // the one follow-up a change during a save asks for
  let failed: string | null = null; // the last save's error, until the next save starts or the edit is undone
  let savedOnce = false;
  let disposed = false;
  let state: AutosaveState = AUTOSAVE_IDLE;
  let waiters: { resolve: () => void; reject: (err: Error) => void }[] = []; // settle() calls not yet answered

  const dirty = () => !equal(latest, saved);
  /** The status follows from where things stand, so every path reports the same way. */
  const report = () => {
    if (!dirty()) failed = null; // an edit undone back to what is saved: nothing is unsaved any more
    const next: AutosaveState = inFlight
      ? { status: "saving", error: null }
      : failed !== null
        ? { status: "error", error: failed }
        : dirty() || !savedOnce
          ? AUTOSAVE_IDLE
          : { status: "saved", error: null };
    if (next.status === state.status && next.error === state.error) return;
    state = next;
    if (!disposed) o.onState?.(state);
  };
  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  /** Saves the newest value now, or, with a save in flight, asks for its one follow-up. */
  const kick = (opts: SaveOptions = {}) => {
    if (inFlight) {
      queued = { keepalive: Boolean(queued?.keepalive || opts.keepalive) };
      return;
    }
    if (!dirty()) return report();
    const value = latest;
    inFlight = true;
    failed = null;
    report();
    let p: Promise<unknown>;
    try {
      p = Promise.resolve(o.save(value, opts.keepalive ? { keepalive: true } : {}));
    } catch (err) {
      p = Promise.reject(err); // a save function that throws before its promise counts as a failed save
    }
    p.then(
      () => {
        saved = value;
        savedOnce = true;
        done();
      },
      (err: unknown) => {
        failed = message(err);
        done();
      },
    );
  };
  const done = () => {
    inFlight = false;
    const next = queued;
    queued = null;
    // The follow-up sends the newest value; one that changed nothing since (or went back to what is saved) is skipped.
    // After a failed save it still goes: the newer edit is the one to save.
    if (next && dirty()) kick(next);
    else report();
    settleCheck();
  };
  /** Answers the settle() calls once no save is in flight: the save failed, or nothing is unsaved; an edit made during
   *  the save with no follow-up queued yet (its 1.2 s still running) is saved now instead of waiting. */
  const settleCheck = () => {
    if (inFlight || !waiters.length) return;
    const ws = waiters;
    if (failed !== null) {
      const err = new Error(failed);
      waiters = [];
      for (const w of ws) w.reject(err);
    } else if (!dirty()) {
      waiters = [];
      for (const w of ws) w.resolve();
    } else {
      clearTimer();
      kick();
    }
  };

  return {
    change(value) {
      if (disposed) return;
      latest = value;
      clearTimer();
      if (inFlight || dirty()) {
        timer = setTimeout(() => {
          timer = null;
          kick();
        }, delay);
      }
      report();
    },
    flush(opts = {}) {
      clearTimer();
      // with a save in flight this asks for the follow-up, which is skipped when it ends if nothing changed meanwhile
      if (inFlight || dirty()) kick(opts);
    },
    settle() {
      return new Promise<void>((resolve, reject) => {
        waiters.push({ resolve, reject });
        clearTimer();
        if (!inFlight && dirty()) kick();
        settleCheck();
      });
    },
    retry() {
      if (disposed) return;
      clearTimer();
      kick();
    },
    dispose() {
      clearTimer();
      disposed = true;
    },
    get state() {
      return state;
    },
  };
}
