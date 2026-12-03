"use client";
// The idle sign-out's warning (security T1.3; the rules are in src/lib/idle.ts): after 13 minutes with no input in any
// scheduler tab of this browser (round 9: IDLE_MS − WARN_MS), a modal alert dialog says when the sign-out happens, with
// "Stay signed in" focused (Enter or Space keeps you in; Esc does too) and "Sign out now" (Tab to it, or click or touch
// it). Input on the dialog isn't activity (watchIdle ignores input while the warning shows), so only these choices
// close it. At IDLE_MS (60 minutes) the tab signs out through the shell's `signOut`, its one sign-out path. Past the deadline with
// a save in flight it says the sign-out waits for the save, with no way to stay. The countdown is visual only: the
// sentence a screen reader announces names the clock time, not a ticking number. The minutes in the words come from
// IDLE_MINUTES. Rendered once by AppShell (AppProvider's signOut) and once by AdvisorShell (AdvisorProvider's; round 9,
// QA S1: advisors see student data too); renders an empty, closed <dialog> otherwise.
import { useEffect, useId, useRef, useState } from "react";
import { browserStore, busyNow, countdownShort, IDLE_MINUTES, watchIdle, type IdleView, type IdleWatch } from "@/lib/idle";
import { when } from "@/lib/time-text"; // the sign-out time in the one time format (round 9, QA U19)
import s from "./ConfirmDialog.module.css";
import { Button } from "./ui";

/** `signOut` is the shell's one sign-out path: AppProvider's on staff pages, AdvisorProvider's on /advisor. */
export function IdleSignOut({ signOut }: { signOut: () => Promise<void> }) {
  const [view, setView] = useState<IdleView | null>(null);
  const watch = useRef<IdleWatch | null>(null);
  // Counts from this browser's stamp only; the sign-in page stamps a sign-in here (markSignedIn). Never the account's
  // lastSignInTime: a sign-in on another device would revive this browser's idle session (security T1.3).
  useEffect(() => {
    const w = watchIdle({
      store: browserStore(),
      target: window,
      doc: document,
      busy: busyNow,
      onView: setView,
      onSignOut: () => void signOut().catch(() => undefined),
    });
    watch.current = w;
    return () => {
      w.stop();
      watch.current = null;
    };
  }, [signOut]);

  const open = view?.phase === "warn" || view?.phase === "busy";
  const waiting = view?.phase === "busy";
  const ref = useRef<HTMLDialogElement>(null);
  const stayRef = useRef<HTMLButtonElement>(null);
  const outRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const bodyId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close(); // and focus goes back where it was
    // keyboard first: Enter keeps you signed in; once only a save holds the sign-out, focus moves to what is left
    if (open) (waiting ? outRef : stayRef).current?.focus();
  }, [open, waiting]);

  return (
    <dialog
      ref={ref}
      className={s.dialog}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onCancel={(e) => {
        e.preventDefault(); // Esc is input: it keeps you in (or, past the deadline, changes nothing)
        if (!waiting) watch.current?.stay();
      }}
    >
      {open && view && (
        <div className="stack-sm">
          <h2 id={titleId} className={s.title}>
            {waiting ? "Signing you out" : "Are you still there?"}
          </h2>
          <p id={bodyId} className="small">
            {waiting
              ? `There was no activity for ${IDLE_MINUTES} minutes. To protect student data, you'll be signed out as soon as the save in progress finishes.`
              : `To protect student data, you'll be signed out at ${when(view.signOutAt)}, after ${IDLE_MINUTES} minutes without activity in any scheduler tab.`}
          </p>
          {!waiting && (
            <p className="small muted" aria-hidden="true">
              {countdownShort(view.msLeft)} left
            </p>
          )}
          <div className={s.actions}>
            {!waiting && (
              <Button ref={stayRef} type="button" variant="primary" onClick={() => watch.current?.stay()}>
                Stay signed in
              </Button>
            )}
            <Button ref={outRef} type="button" onClick={() => void signOut().catch(() => undefined)}>
              Sign out now
            </Button>
          </div>
        </div>
      )}
    </dialog>
  );
}
