/** How long the Google popup may sit without a result before we give up. */
export const SIGN_IN_WAIT_MS = 60_000;
/** How often we read `popup.closed` after hooking `window.open`. */
export const POPUP_POLL_MS = 250;
/** After we see the popup close, wait this long for Firebase to finish a successful sign-in. */
export const POPUP_CLOSE_GRACE_MS = 750;

export function signInWaitMessage(): string {
  return "Sign-in took too long. Close any leftover Google window and try again.";
}

/** Round 6 §4.1: the site address isn't in Firebase Auth's authorized domains (a one-time handoff item, needed only
 *  when the address changes). Step 5 of docs/HANDOFF.md (§5 "Domain / model key"). */
export const UNAUTHORIZED_DOMAIN_MESSAGE =
  "This site address isn't set up for Google sign-in yet. The project owner must add it (handoff guide, step 5).";

export function signInPopupMessage(code = ""): string {
  if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
    return "The sign-in window closed before Google finished. Try again.";
  }
  if (code === "auth/popup-blocked") {
    return "The sign-in window was blocked. Allow pop-ups for this site and try again.";
  }
  if (code === "auth/timeout") return signInWaitMessage();
  if (code === "auth/unauthorized-domain") return UNAUTHORIZED_DOMAIN_MESSAGE;
  if (code === "auth/internal-error") {
    return "Google sign-in could not complete. Try again.";
  }
  return code ? `Sign-in failed (${code}). Try again.` : "Sign-in failed. Try again.";
}

/** What a failed sign-in says (2026-10-31): a Firebase `auth/…` code in words, else the server's own message (from
 *  /api/me, e.g. "The activity log has no signing key …"), never a bare "Sign-in failed" that hides why. */
export function signInErrorMessage(e: unknown): string {
  const code = (e as { code?: unknown })?.code;
  if (typeof code === "string" && code.startsWith("auth/")) return signInPopupMessage(code);
  const message = e instanceof Error ? e.message.trim() : "";
  return message || signInPopupMessage(typeof code === "string" ? code : "");
}

export function withTimeout<T>(promise: Promise<T>, ms = SIGN_IN_WAIT_MS, message = signInWaitMessage()): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(Object.assign(new Error(message), { code: "auth/timeout" })), ms);
    promise.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

export type PopupHandle = { closed: boolean };

/**
 * Resolves once a popup was seen open and then closed. Does not resolve if it never opened
 * (blocked / not yet created). Used so we do not wait on Firebase's ~15 s cross-origin poll.
 */
export function watchOpenedPopup(
  getPopup: () => PopupHandle | null,
  opts?: { pollMs?: number; graceMs?: number; wait?: (ms: number) => Promise<void> },
): { stop: () => void; closed: Promise<void> } {
  const pollMs = opts?.pollMs ?? POPUP_POLL_MS;
  const graceMs = opts?.graceMs ?? POPUP_CLOSE_GRACE_MS;
  const wait = opts?.wait ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  let stopped = false;
  let sawOpen = false;
  const closed = (async () => {
    while (!stopped) {
      const popup = getPopup();
      if (popup && !popup.closed) sawOpen = true;
      if (sawOpen && (!popup || popup.closed)) {
        if (graceMs > 0) await wait(graceMs);
        return;
      }
      await wait(pollMs);
    }
  })();
  return {
    stop: () => {
      stopped = true;
    },
    closed,
  };
}

/** Replace `window.open` so we can poll the same Window Firebase just created. */
export function hookWindowOpen(): { restore: () => void; getPopup: () => PopupHandle | null } {
  const orig = window.open.bind(window);
  let popup: Window | null = null;
  window.open = (...args: Parameters<typeof window.open>) => {
    popup = orig(...args);
    return popup;
  };
  return {
    restore: () => {
      window.open = orig;
    },
    getPopup: () => popup,
  };
}

export function popupClosedError(): Error & { code: string } {
  return Object.assign(new Error(signInPopupMessage("auth/popup-closed-by-user")), {
    code: "auth/popup-closed-by-user",
  });
}

/** Win with `work`, or reject ~1–2 s after the hooked popup closes. Overall cap stays `SIGN_IN_WAIT_MS`. */
export function racePopupClosed<T>(work: Promise<T>, closed: Promise<void>, waitMs = SIGN_IN_WAIT_MS): Promise<T> {
  return withTimeout(
    Promise.race([
      work,
      closed.then(() => {
        throw popupClosedError();
      }),
    ]),
    waitMs,
  );
}

/** After `router.replace(home)` the sign-in page stays on screen until the next page has rendered. Past this long,
 *  the button comes back and a line says to reload (round 8, QA U01: the page sat on "Signing in…" for good). */
export const NAVIGATION_WAIT_MS = 8_000;

export function navigationSlowMessage(): string {
  return "Taking longer than usual… reload this page.";
}

/**
 * Calls `onSlow` once if nothing cancelled the watch within `waitMs`: the handoff to the app is taking longer than it
 * should, so the page clears its busy state and shows `navigationSlowMessage()`. The returned function cancels the
 * watch; the page calls it when it unmounts (a finished navigation), so a stale timer never fires on a gone page.
 */
export function watchNavigation(
  onSlow: () => void,
  opts?: { waitMs?: number; wait?: (ms: number) => Promise<void> },
): () => void {
  const waitMs = opts?.waitMs ?? NAVIGATION_WAIT_MS;
  const wait = opts?.wait ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  let cancelled = false;
  void wait(waitMs).then(() => {
    if (!cancelled) onSlow();
  });
  return () => {
    cancelled = true;
  };
}
