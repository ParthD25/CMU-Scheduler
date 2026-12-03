"use client";
// Compact entrance for staff and program advisors. Google popup ->
// GET /api/me -> "/" (staff) or "/advisor" (an advisor) when the exact address has a role; otherwise the denied notice
// shows the user's own address (and, for a former advisor, that the access ended or was removed on <date>) and the
// session is signed out so another account can be tried.
import { Lock } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { getRedirectResult, signInWithPopup, signInWithRedirect, signOut } from "firebase/auth";
import { Button, Notice } from "@/components/ui";
import { lockText } from "@/lib/access-state";
import { expiredMessage, removedMessage } from "@/lib/advisors";
import { getMe } from "@/lib/api";
import type { Me } from "@/lib/types";
import { firebaseAuth, googleProvider, isFirebaseConfigured, isFirebaseEmulator } from "@/lib/firebase";
import { browserStore, idleNotice, markSignedIn, SIGNED_OUT_KEY } from "@/lib/idle";
import {
  hookWindowOpen,
  navigationSlowMessage,
  racePopupClosed,
  signInErrorMessage,
  watchNavigation,
  watchOpenedPopup,
  withTimeout,
} from "@/lib/signin";
import s from "./page.module.css";

/** "slow" (round 8, QA U01): the handoff to the app is taking longer than 8 s; the button is back and a line says to
 *  reload, instead of "Signing in…" for good. */
type State =
  | { kind: "idle" | "busy" | "slow" }
  | { kind: "denied"; email: string; former?: string }
  | { kind: "error"; message: string };

/** Where a signed-in person goes: staff to the app, an advisor (brief 4) to their own view, nobody else anywhere. */
const homeFor = (me: Me) => (me.role === "advisor" ? "/advisor" : me.role ? "/" : null);
/** A former advisor is told what happened (end date passed, or removed on a date), not "hasn't been added yet"; round
 *  6: so are the former App owner ("Ownership moved to … on …") and the owner's address from a re-created account. */
const formerFor = (me: Me) =>
  lockText({ accessCode: me.accessCode, ownershipMovedTo: me.ownershipMovedTo }) ??
  (me.advisorExpiredAt ? expiredMessage(me.advisorExpiredAt) : me.advisorRemovedAt ? removedMessage(me.advisorRemovedAt) : undefined);

/** Security T1.3: "You were signed out after N minutes without activity." (IDLE_MINUTES, 60 since 2026-11-05) for 10 minutes after an idle sign-out in
 *  any tab (src/lib/idle.ts); null on the server and when storage is blocked. */
const noSubscribe = () => () => undefined;
const readIdleNotice = () => idleNotice(browserStore().get(SIGNED_OUT_KEY), Date.now());
/** Security T1.3: a sign-in that just happened on this page is input on this browser, so the idle sign-out counts from
 *  it (markSignedIn). An already-signed-in visit stamps nothing, so a restored idle session can't revive itself here. */
const stampSignIn = () => markSignedIn(browserStore(), Date.now());

/** Google "G" drawn in currentColor (the page keeps CMU red for the action itself). */
function GoogleMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden focusable="false">
      <path
        fill="currentColor"
        d="M21.6 12.23c0-.68-.06-1.36-.18-2.02H12v3.83h5.38a4.6 4.6 0 0 1-2 3.02v2.5h3.23c1.89-1.74 2.99-4.31 2.99-7.33ZM12 22c2.7 0 4.97-.9 6.62-2.43l-3.23-2.51c-.9.6-2.04.96-3.39.96-2.6 0-4.81-1.76-5.6-4.12H3.07v2.59A10 10 0 0 0 12 22Zm-5.6-8.1a6 6 0 0 1 0-3.8V7.51H3.07a10 10 0 0 0 0 8.98L6.4 13.9ZM12 5.98c1.47 0 2.79.5 3.83 1.5l2.86-2.87A9.6 9.6 0 0 0 12 2a10 10 0 0 0-8.93 5.51L6.4 10.1C7.19 7.74 9.4 5.98 12 5.98Z"
      />
    </svg>
  );
}

export default function SignInPage() {
  const router = useRouter();
  const [state, setState] = useState<State>({ kind: "idle" });
  const [policy, setPolicy] = useState(false);
  const idleNote = useSyncExternalStore(noSubscribe, readIdleNotice, () => null);

  // The handoff to the app: this page stays on screen (still "busy") until the next page has rendered. If that takes
  // longer than 8 s, busy clears and a line says to reload; a finished navigation unmounts the page and cancels the
  // watch (round 8, QA U01). Shared by the mount effect and the button.
  const cancelWatch = useRef<(() => void) | null>(null);
  const leaveFor = useCallback(
    (home: string) => {
      router.replace(home);
      cancelWatch.current?.();
      cancelWatch.current = watchNavigation(() => setState({ kind: "slow" }));
    },
    [router],
  );
  useEffect(() => () => cancelWatch.current?.(), []);

  // Redirect return (popup fallback or emulator "Use this tab") or an already-signed-in visit.
  useEffect(() => {
    if (!isFirebaseConfigured) return;
    let live = true;
    const auth = firebaseAuth();
    getRedirectResult(auth)
      .catch(() => null)
      .then((cred) => {
        if (cred) stampSignIn(); // back from a sign-in in this tab, not an already-signed-in visit
        return auth.authStateReady();
      })
      .then(async () => {
        const user = auth.currentUser;
        if (!user || !live) return;
        setState({ kind: "busy" });
        try {
          const me = await withTimeout(getMe());
          if (!live) return;
          const home = homeFor(me);
          if (home) {
            leaveFor(home);
            return;
          }
          setState({ kind: "denied", email: me.email || user.email || "", former: formerFor(me) });
          await signOut(auth);
        } catch (e) {
          if (live) setState({ kind: "error", message: signInErrorMessage(e) });
        }
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [leaveFor]);

  async function signIn() {
    setState({ kind: "busy" });
    try {
      const auth = firebaseAuth();
      const provider = googleProvider();
      const hook = hookWindowOpen();
      const watch = watchOpenedPopup(hook.getPopup);
      let cred;
      try {
        cred = await racePopupClosed(signInWithPopup(auth, provider), watch.closed);
      } finally {
        watch.stop();
        hook.restore();
      }
      stampSignIn();
      const me = await withTimeout(getMe());
      const home = homeFor(me);
      if (home) {
        leaveFor(home);
        return;
      }
      setState({ kind: "denied", email: me.email || cred.user.email || "", former: formerFor(me) });
      await signOut(auth);
    } catch (e) {
      // 2026-10-31: the server's own reason (a staff sign-in refused for a missing AUDIT_HMAC_KEYS showed only
      // "Sign-in failed. Try again."); a Firebase code still in words
      setState({ kind: "error", message: signInErrorMessage(e) });
    }
  }

  async function signInHere() {
    setState({ kind: "busy" });
    try {
      await withTimeout(signInWithRedirect(firebaseAuth(), googleProvider()));
    } catch (e) {
      setState({ kind: "error", message: signInErrorMessage(e) });
    }
  }

  const cmu = state.kind === "denied" && /@(andrew\.)?cmu\.edu$/i.test(state.email);

  return (
    <main className={s.page}>
      <div className={s.column}>
        <header className={s.brand}>
          <span className={s.mark} aria-hidden>H</span>
          <div><p className={s.college}>Heinz College</p><p className="muted">Scheduling workspace</p></div>
        </header>
        <section className={s.card} aria-labelledby="signin-title">
          <p className={s.eyebrow}>STAFF AND PROGRAM ADVISORS</p>
          <h1 id="signin-title">Program Scheduler</h1>
          <p className={s.intro}>Sign in to prepare schedules, review placements and manage your terms.</p>
          {isFirebaseEmulator && (
            <div className={s.local}>
              <strong>Local test workspace</strong>
              <p>This opens Firebase’s test account chooser, not your real Google account.</p>
              <p>Choose <b>Scheduling Lead</b> for scheduling, or <b>Team Admin</b> to manage access.</p>
            </div>
          )}
          {!isFirebaseConfigured && <Notice tone="warn">Sign-in is unavailable. Contact the workspace administrator.</Notice>}
          <Button variant="primary" className={s.google} onClick={() => void signIn()}
            disabled={state.kind === "busy" || !isFirebaseConfigured}>
            {isFirebaseEmulator ? <Lock size={16} aria-hidden /> : <GoogleMark />}
            {state.kind === "busy" ? "Signing in…" : isFirebaseEmulator ? "Choose a test account" : "Continue with Google"}
          </Button>
          {isFirebaseEmulator && <button type="button" className={s.linkButton} onClick={() => void signInHere()}>
            Use this tab instead
          </button>}
          {!isFirebaseEmulator && <p className={s.help}>Use the Google account your scheduling administrator has approved.</p>}
          <div aria-live="polite">
            {idleNote && state.kind === "idle" && <Notice tone="info">{idleNote}</Notice>}
            {state.kind === "slow" && (
              <Notice
                tone="warn"
                actions={
                  <Button size="sm" variant="secondary" onClick={() => window.location.reload()}>
                    Reload
                  </Button>
                }
              >
                {navigationSlowMessage()}
              </Notice>
            )}
            {state.kind === "denied" && state.former && <Notice tone="warn">{state.former}</Notice>}
            {state.kind === "denied" && !state.former && <Notice tone="bad">
              <strong>No access for <span className="mono">{state.email}</span>.</strong>{" "}
              {cmu ? "This CMU account hasn't been added yet. " : "This address hasn't been added yet. "}
              Ask your scheduling administrator to add you.
            </Notice>}
            {state.kind === "error" && (
              <Notice
                tone="bad"
                actions={
                  <Button size="sm" variant="secondary" onClick={() => void signIn()} disabled={!isFirebaseConfigured}>
                    Try again
                  </Button>
                }
              >
                {state.message}
              </Notice>
            )}
          </div>
          <p className={s.help}>Need access? Contact your scheduling administrator.</p>
        </section>
        <footer className={s.footer}>
          <p>Staff and program advisors only. Andrew IDs and names are stored as uploaded.</p>
          <button type="button" className={s.linkButton} aria-expanded={policy} aria-controls="data-handling"
            onClick={() => setPolicy((v) => !v)}>How student data is handled</button>
          {policy && <ul id="data-handling" className={s.policy}>
            <li>Access is granted to individual approved accounts.</li>
            <li>Andrew IDs and names stay as uploaded. Other personal columns (gender, email, date of birth) are dropped before upload.</li>
            <li>Saved schedules and edits remain in version history.</li>
            <li>Every download and every change is recorded in the activity log.</li>
          </ul>}
        </footer>
      </div>
    </main>
  );
}
