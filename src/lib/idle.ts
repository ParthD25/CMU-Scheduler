// Idle sign-out (security T1.3; round 9: 15 minutes; 2026-11-05: 60 minutes at the scheduling lead's request; staff
// pages and /advisor, QA S1): a tab signs out after IDLE_MS (60 minutes) with no input in ANY scheduler tab of this
// browser, with a warning WARN_MS (2 minutes) before, at 58 minutes ("Stay signed in"). Every sentence builds its minutes from these constants. Client-only: it closes the
// "laptop left open" gap; every server check is unchanged. It reuses the shell's one sign-out path (AppProvider's or
// AdvisorProvider's signOut: the tab's session and cached student data go, then Firebase signs out, which every other
// tab of this browser hears and follows to /signin).
//   - Cross-tab: each tab's latest input is stamped in localStorage (ACTIVITY_KEY, flushed at most once a second and at
//     once on "Stay signed in"); every tab counts from the newest stamp, so working in one tab keeps the others in.
//     Storage is wrapped in try/catch everywhere (private windows, blocked site data, a full quota); without it a tab
//     counts its own input only.
//   - The deadline comes first: input after IDLE_MS idle (a laptop opened after a night, a tab restored by the
//     browser) never revives the session, and a page load alone isn't input once a stamp exists.
//   - Activity is this browser's own: a sign-in on its sign-in page is stamped as input (markSignedIn); a sign-in of
//     the same account on another device is not (the account's server-side sign-in time is never read).
//   - One clock: every stamp is this browser's Date.now() and is compared with it, so a clock that is simply wrong
//     changes nothing. A stamp later than now counts as now; one further ahead than CLOCK_SKEW_MS is not trusted
//     (a restored tab with one signs out), and real input or a sign-in replaces it.
//   - While the warning shows, input in the tab doesn't count: the person chooses (Stay signed in, Esc, Sign out now).
//   - A save in flight (any non-GET request through src/lib/api.ts: an upload, a build, an edit) holds the sign-out
//     until it ends, then it happens at once; never more than BUSY_GRACE_MS (2 minutes) past the deadline (a hung
//     request, or an upload or build left running while nobody is at the computer).
// Pure parts (the state machine, the stamps) plus watchIdle, a small controller with injected storage, event targets
// and clock, so node:test drives it with mock timers. src/components/IdleSignOut.tsx is the thin React wrapper.

/** 2026-11-05 (the scheduling lead asked for an hour; the owner agreed): an hour without input signs a tab out.
 *  Round 9 had a quarter of that. Inactivity only: any input in any scheduler tab of this browser restarts it. */
export const IDLE_MS = 60 * 60_000;
/** The warning shows this long before the sign-out. */
export const WARN_MS = 2 * 60_000;
/** At most this long past the deadline, a save in flight still holds the sign-out. */
export const BUSY_GRACE_MS = 2 * 60_000;
/** IDLE_MS in whole minutes, for the sentences ("after N minutes"). */
export const IDLE_MINUTES = Math.round(IDLE_MS / 60_000);
export const TICK_MS = 1_000;
/** A stamp further ahead than this is ignored (a clock moved back, or a value no tab wrote). */
export const CLOCK_SKEW_MS = 60_000;
/** The sign-in page says why for this long after an idle sign-out. */
export const NOTICE_MS = 10 * 60_000;

export const ACTIVITY_KEY = "heinz.idle.lastActive";
export const SIGNED_OUT_KEY = "heinz.idle.signedOutAt";
/** Input that counts. Programmatic focus, timers and live updates don't fire these. */
export const ACTIVITY_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;

export const IDLE_SIGNED_OUT_TEXT = `You were signed out after ${IDLE_MINUTES} minutes without activity. Sign in again to continue.`;

/** active: nothing shown · warn: the warning, msLeft to go · busy: past the deadline, waiting for a save to end ·
 *  signout: now. `signOutAt` is the deadline (the newest input + IDLE_MS). */
export type IdlePhase = "active" | "warn" | "busy" | "signout";
export interface IdleView {
  phase: IdlePhase;
  signOutAt: number;
  msLeft: number;
}

/** The state machine: where a tab stands, from the newest input anywhere, the time and whether a save is in flight. */
export function idleView(lastActive: number, now: number, busy: boolean): IdleView {
  const signOutAt = lastActive + IDLE_MS;
  const msLeft = Math.max(0, signOutAt - now);
  if (now < signOutAt - WARN_MS) return { phase: "active", signOutAt, msLeft };
  if (now < signOutAt) return { phase: "warn", signOutAt, msLeft };
  if (busy && now < signOutAt + BUSY_GRACE_MS) return { phase: "busy", signOutAt, msLeft: 0 };
  return { phase: "signout", signOutAt, msLeft: 0 };
}

/** A stored stamp as a time, or null (missing, not a plain number, or more than CLOCK_SKEW_MS ahead). A stamp just
 *  ahead (another tab's clock read a moment later) counts as now, so no stamp ever postpones the deadline. */
export function parseStamp(raw: string | null | undefined, now: number): number | null {
  const text = (raw ?? "").trim();
  if (!/^\d{1,16}$/.test(text)) return null;
  const t = Number(text);
  return t > now + CLOCK_SKEW_MS ? null : Math.min(t, now);
}

/** Where a tab starts counting, from the stored stamp as text (`raw`): this browser's own record (a fresh sign-in here
 *  wrote it through markSignedIn; an old stamp from a session that went idle is not input). With storage blocked, or
 *  no stamp yet (the first load with this feature, so no one is signed out the moment it ships), the load itself
 *  counts. A stamp that is there but can't be trusted (far ahead of this clock, or not a time) vouches for no input,
 *  and isn't "no stamp" either: the tab starts past its deadline, and signing in again replaces the stamp. */
export function startingActivity(o: { raw: string | null; now: number; storageOk: boolean }): number {
  if (!o.storageOk || o.raw === null) return o.now;
  return parseStamp(o.raw, o.now) ?? -Infinity;
}

/** A sign-in on this browser's sign-in page (security T1.3): input, stamped for the tab it opens and the others. Not
 *  Firebase's user.metadata.lastSignInTime: that is the account's latest sign-in on any device (Firebase refreshes it
 *  on every page load), so a sign-in at home would revive the session a browser at the office left idle. */
export function markSignedIn(store: IdleStore, now: number): void {
  // Replaces whatever is there, so no stale stamp and none from a clock that was ahead can outrun the sign-in. The old
  // stamp goes first: if the write then fails (a full quota), no stamp is left (the load counts) rather than the stale
  // one, which would sign the new session out at once, every time.
  store.remove(ACTIVITY_KEY);
  store.set(ACTIVITY_KEY, String(now));
}

/** The sign-in page's sentence after an idle sign-out (within NOTICE_MS of it), else null. */
export function idleNotice(raw: string | null | undefined, now: number): string | null {
  const at = parseStamp(raw, now);
  return at !== null && now - at < NOTICE_MS ? IDLE_SIGNED_OUT_TEXT : null;
}

/** "4:05": minutes and seconds left, rounded up (the last second shows 0:01). */
export function countdownShort(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// ---- busy: writes in flight (src/lib/api.ts request() wraps every non-GET) ----
let inFlight = 0;
/** Counts `p` as a write in flight until it settles; returns it unchanged. */
export function trackBusy<T>(p: Promise<T>): Promise<T> {
  inFlight++;
  const done = () => {
    inFlight = Math.max(0, inFlight - 1);
  };
  p.then(done, done);
  return p;
}
export const busyNow = (): boolean => inFlight > 0;

// ---- storage ----
export interface IdleStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
  /** false once any access threw. */
  readonly ok: boolean;
}

/** localStorage with every access in try/catch; a failure turns `ok` off and is otherwise ignored. */
export function browserStore(): IdleStore {
  let ok = true;
  const attempt = <R>(fn: (ls: Storage) => R, fallback: R): R => {
    try {
      return fn(window.localStorage);
    } catch {
      ok = false;
      return fallback;
    }
  };
  return {
    get: (key) => attempt((ls) => ls.getItem(key), null),
    set: (key, value) => attempt((ls) => ls.setItem(key, value), undefined),
    remove: (key) => attempt((ls) => ls.removeItem(key), undefined),
    get ok() {
      return ok;
    },
  };
}

// ---- the controller ----
export interface IdleWatchOptions {
  store: IdleStore;
  /** window: the input events, "storage" (another tab stamped) and "focus". */
  target: EventTarget;
  /** document: "visibilitychange" (a tab coming back after sleep checks at once instead of at its next tick). */
  doc?: EventTarget;
  busy: () => boolean;
  /** Called when the phase changes, and every second while the warning counts down. */
  onView: (view: IdleView) => void;
  /** Called once, at the deadline. */
  onSignOut: () => void;
  now?: () => number;
}

export interface IdleWatch {
  /** "Stay signed in" (its button, or Esc on the dialog): input, stamped for the other tabs at once. The one input that
   *  counts while the warning shows. */
  stay(): void;
  check(): void;
  stop(): void;
}

export function watchIdle(o: IdleWatchOptions): IdleWatch {
  const now = o.now ?? (() => Date.now());
  const t0 = now();
  const raw0 = o.store.get(ACTIVITY_KEY);
  /** This tab's newest input. */
  let own = startingActivity({ raw: raw0, now: t0, storageOk: o.store.ok });
  let shown = "";
  let done = false;
  o.store.remove(SIGNED_OUT_KEY); // a signed-in shell: the sign-in page's sentence is history

  const shared = (t: number) => parseStamp(o.store.get(ACTIVITY_KEY), t) ?? -Infinity;
  /** Stamps this tab's newest input for the other tabs when it is newer than the stamp there, and returns the newest
   *  input anywhere. Compared with what is stored, not with what this tab wrote last (security T1.3): an older value
   *  never replaces a newer one (another tab's input, a sign-in), and a stamp from the future, which parseStamp
   *  ignores, never blocks real input from being stamped. */
  const flush = (t: number) => {
    own = Math.min(own, t); // this tab's own input later than now (its clock went back) counts as now, never later
    const stored = shared(t);
    if (own > stored) o.store.set(ACTIVITY_KEY, String(own));
    return Math.max(own, stored);
  };
  const check = () => {
    if (done) return;
    const t = now();
    const view = idleView(flush(t), t, o.busy());
    if (view.phase === "signout") return finish(t, view);
    const key = view.phase === "warn" ? `warn ${Math.ceil(view.msLeft / 1000)}` : view.phase;
    if (key !== shown) {
      shown = key;
      o.onView(view);
    }
  };
  /** Input at `t` moves the deadline, unless it already passed (then input never revives the session). */
  const count = (t: number) => {
    // past the deadline by this tab's own input: input now counts only if another tab's is recent enough
    if (t - own >= IDLE_MS) {
      const phase = idleView(Math.max(own, shared(t)), t, o.busy()).phase;
      if (phase === "signout" || phase === "busy") return check();
    }
    own = t;
    if (shown !== "active") check(); // the warning closes at once
  };
  const activity = () => {
    if (done) return;
    // While the warning (or the wait for a save) shows, input doesn't count (security T1.3): these listeners run before
    // the dialog's buttons, so the press, touch or Tab aimed at "Sign out now" would close the dialog before its click
    // lands. Only the dialog's own choices decide (stay(), or AppProvider's signOut); the clock is still checked, for a
    // tab whose timers slept past the deadline.
    if (shown !== "active") return check();
    count(now());
  };
  const onStorage = (e: Event) => {
    const key = (e as StorageEvent).key;
    if (key === undefined || key === null || key === ACTIVITY_KEY) check();
  };
  const timer = setInterval(check, TICK_MS);
  const opts = { capture: true, passive: true } as const;
  for (const type of ACTIVITY_EVENTS) o.target.addEventListener(type, activity, opts);
  o.target.addEventListener("storage", onStorage);
  o.target.addEventListener("focus", check);
  o.doc?.addEventListener("visibilitychange", check);

  function stop() {
    clearInterval(timer);
    for (const type of ACTIVITY_EVENTS) o.target.removeEventListener(type, activity, opts);
    o.target.removeEventListener("storage", onStorage);
    o.target.removeEventListener("focus", check);
    o.doc?.removeEventListener("visibilitychange", check);
  }
  function finish(t: number, view: IdleView) {
    done = true;
    stop();
    o.store.set(SIGNED_OUT_KEY, String(t));
    shown = view.phase;
    o.onView(view);
    o.onSignOut();
  }

  check(); // at once: a restored tab whose session went idle signs out now
  return {
    stay() {
      if (done) return;
      count(now());
      if (!done) flush(now());
    },
    check,
    stop() {
      done = true;
      stop();
    },
  };
}
