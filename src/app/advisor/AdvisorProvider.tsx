"use client";
// Auth gate for the advisor view (brief 4). A separate provider from the staff AppProvider on purpose: that one loads
// staff-only routes (/api/terms, …) which answer 403 for an advisor. This one calls only /api/me and the /api/advisor
// routes, so nothing beyond the advisor's own programs and terms is ever requested.
//   signed out → /signin · staff → / (their pages cover every program) · advisor → the view
//   an advisor whose end date passed (at sign-in, at the end date in an open tab, or on any request) → a screen with
//   the date: "Your advisor access ended on <date>. Ask the program office to extend it."
//   an advisor removed while the tab is open → the view locks within a second (src/lib/access-watch.ts) and signs out
//   round 6: the same check refreshes the watermark's IP, fails closed (two checks in a row with no answer pause edits
//   and downloads and blank protected data until one succeeds), and says so once when Can edit / Read only or downloads
//   change live (round 5 live retest §12.2; never a sign-out).
//   round 10 (A10): the platform operator with a preview named in this tab (advisor-preview.ts) → that advisor's view,
//   read only (no edits, no downloads, no Ask), with no access watch (the row is the advisor's, not the operator's).
import { onAuthStateChanged, signOut as fbSignOut, type User } from "firebase/auth";
import { useParams, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Button, Notice, Panel } from "@/components/ui";
import { afterCheck, CHECK_START, classifyCheckError, CONFIRM_RETRY_MS, liveFieldsOf, permissionChangeNotice, type CheckResult, type CheckState } from "@/lib/access-state";
import { createChangeOwed, watchAccess, watchExpiry, type AccessTrigger } from "@/lib/access-watch";
import { previewAdvisorOf, setPreviewAdvisor } from "@/lib/advisor-preview";
import { expiredMessage, removedMessage } from "@/lib/advisors";
import * as api from "@/lib/api";
import { installClientErrors, setReportTerm } from "@/lib/client-errors";
import { firebaseAuth, isFirebaseConfigured } from "@/lib/firebase";
import { bindSession, clearSession } from "@/lib/session";
import { isStaffRole } from "@/lib/roles";
import { showToast } from "@/lib/toast";
import type { AdvisorHome, Me } from "@/lib/types";

const REMOVED_NOW = "Your access to the advisor view was removed. Ask the program office if you still need it.";
const SESSION_ENDED =
  "Your sign-in ended: you signed out in another tab, or your access changed. Sign in again; if your access was removed, the sign-in page says when.";
/** True while this provider is signing out on purpose (the Sign out button, or a lock): the sign-out handler then
 *  doesn't treat the ended session as a lock. Module state, not a ref: it is never part of what React renders. */
let leaving = false;
/** The grant on screen, for the access check to compare a fresh answer against (module state for the same reason). */
let shownGrant: Me["advisor"] = null;
/** Round 6 §7 and §12.2, module state for the same reason: the run of checks that got no answer, the one confirming
 *  retry (and what it runs), and the permissions on screen (so a change is told once). */
let checkState: CheckState = CHECK_START;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryCheck: (() => void) | null = null;
/** Review of #157: a row-woken check that got no answer yet, so the retry or the next poll asks for the row again. */
let changeOwed = createChangeOwed();
let shownPerms: { canEdit: boolean; canDownload: boolean } | null = null;

export interface AdvisorContextValue {
  user: User;
  /** The latest answer as the server gave it (me.canEdit / me.canDownload are the permissions themselves: the stamp,
   *  the screenshot deterrence and the colophon follow them). */
  me: Me;
  /** What the controls follow: the permissions, both off while the access can't be confirmed (round 6 §7). */
  canEdit: boolean;
  canDownload: boolean;
  accessUnconfirmed: boolean;
  /** The address the server saw on the latest check (the watermark, §6). */
  clientIp: string | null;
  home: AdvisorHome;
  refreshHome: () => Promise<void>;
  signOut: () => Promise<void>;
  /** Round 10 (A10): the advisor the platform operator previews (read only), or null for an advisor's own view. */
  preview: string | null;
  /** Round 10 (A10): leave the preview (back to the Advisors tab). */
  endPreview: () => void;
  /** Plain words for an API error. An access denial (any 401, a 403 coded access_ended or no_access) locks the whole
   *  view at once; any other 403 (a term or student outside the grant) stays inline and re-checks the access. */
  failure: (e: unknown) => string;
}

type Gate =
  | { kind: "loading" }
  | { kind: "signedOut" }
  | { kind: "staff" }
  | { kind: "ended"; message: string; email: string }
  | { kind: "denied"; email: string; removed?: string }
  /** Access went away while the view was open: the view is gone and the session signed out. */
  | { kind: "locked"; why: "removed" | "session" }
  | { kind: "error"; message: string }
  | { kind: "ready"; user: User; me: Me; home: AdvisorHome; preview?: string };

const AdvisorContext = createContext<AdvisorContextValue | null>(null);

export function useAdvisor(): AdvisorContextValue {
  const ctx = useContext(AdvisorContext);
  if (!ctx) throw new Error("useAdvisor() must be used inside <AdvisorProvider>.");
  return ctx;
}

const text = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");
/** The server's "Your advisor access ended on <date>…" (a 403 coded access_ended), else null. */
const endedText = (e: unknown) => (e instanceof api.ApiError && e.status === 403 && e.code === "access_ended" ? e.message : null);

export function AdvisorProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [gate, setGate] = useState<Gate>(() =>
    isFirebaseConfigured ? { kind: "loading" } : { kind: "error", message: "Sign-in is not configured." },
  );
  const [clientIp, setClientIp] = useState<string | null>(null);
  /** server − browser, from each answer: the end-date timer runs on the server's clock. */
  const [offsetMs, setOffsetMs] = useState(0);
  const settle = useCallback(
    async (user: User, me: Me) => {
      setClientIp(liveFieldsOf(me).clientIp);
      setOffsetMs(liveFieldsOf(me).offsetMs);
      const preview = me.operator === true ? previewAdvisorOf() : null;
      if (me.operator !== true && previewAdvisorOf()) setPreviewAdvisor(null); // a leftover in someone else's session
      if (preview) {
        // round 10 (A10): the operator's read-only look at one advisor's view, as that advisor sees it
        const home = await api.getAdvisorHome({ previewAdvisor: preview });
        const advisor = { programs: home.programs, expiresAt: home.expiresAt, expiresInDays: home.expiresInDays, note: home.note, newestTermOnly: home.newestTermOnly, autoPublished: home.autoPublished };
        setGate({ kind: "ready", user, me: { ...me, email: home.email, role: "advisor", advisor, canEdit: false, canDownload: false }, home, preview });
      } else if (me.role === "advisor") {
        const home = await api.getAdvisorHome();
        setGate({ kind: "ready", user, me, home });
      } else if (isStaffRole(me.role)) {
        setGate({ kind: "staff" });
        router.replace("/");
      } else if (me.advisorExpiredAt) {
        setGate({ kind: "ended", message: expiredMessage(me.advisorExpiredAt), email: me.email || user.email || "" });
      } else {
        const removed = me.advisorRemovedAt ? removedMessage(me.advisorRemovedAt) : undefined;
        setGate({ kind: "denied", email: me.email || user.email || "", removed });
      }
    },
    [router],
  );

  useEffect(() => {
    if (!isFirebaseConfigured) return;
    let seq = 0;
    return onAuthStateChanged(firebaseAuth(), (user) => {
      const mine = ++seq;
      bindSession(user?.uid ?? null);
      if (!user) {
        // The locked screen outlives its own sign-out. A session that ends under an open view (Firebase refused a
        // revoked sign-in before our access check answered, or a sign-out in another tab) locks too, instead of a
        // silent bounce to /signin; a sign-out of our own goes to /signin.
        const ownSignOut = leaving;
        leaving = false;
        setGate((g) => (g.kind === "locked" ? g : g.kind === "ready" && !ownSignOut ? { kind: "locked", why: "session" } : { kind: "signedOut" }));
        return;
      }
      api.getMe().then(
        (me) => (mine === seq ? settle(user, me) : undefined),
        (e) => mine === seq && setGate({ kind: "error", message: text(e) }),
      ).catch((e) => {
        if (mine !== seq) return;
        const ended = endedText(e);
        const email = user.email ?? "";
        setGate(
          ended
            ? { kind: "ended", message: ended, email }
            : api.accessDenied(e)
              ? { kind: "denied", email }
              : { kind: "error", message: text(e) },
        );
      });
    });
  }, [settle]);
  useEffect(() => {
    if (gate.kind === "signedOut") router.replace("/signin");
  }, [gate.kind, router]);
  // round 10 (F3): this tab's uncaught errors go to the error log while the advisor is signed in
  const signedIn = gate.kind === "ready";
  useEffect(() => (signedIn ? installClientErrors(api.sendErrorReport) : undefined), [signedIn]);
  // 2026-11-09 (PR #136 review, Bugbot): the owner's Logs say which term an advisor tab's failure happened in, the one
  // in the address (/advisor/[termId]), its id only; none on the advisor's home
  const params = useParams<{ termId?: string }>();
  const shownTermId = typeof params?.termId === "string" ? params.termId : null;
  useEffect(() => setReportTerm(shownTermId), [shownTermId]);

  const signOut = useCallback(async () => {
    leaving = true;
    clearSession();
    await fbSignOut(firebaseAuth());
  }, []);

  const endWith = useCallback((message: string) => {
    setGate((g) => (g.kind === "ready" ? { kind: "ended", message, email: g.me.email } : g));
  }, []);

  /** Access is gone: the view (and every student it showed) unmounts now, then the Firebase session ends (unless Firebase
   *  already ended it, refusing a revoked sign-in: the screen then still says why). */
  const lock = useCallback(() => {
    setGate((g) => (g.kind === "ended" ? g : { kind: "locked", why: "removed" }));
    if (firebaseAuth().currentUser) void signOut();
  }, [signOut]);

  /** An access denial → the ended screen (with the date) or the lock. True when it was one. */
  const lockOn = useCallback(
    (e: unknown) => {
      const ended = endedText(e);
      if (ended) endWith(ended);
      else if (api.accessDenied(e)) lock();
      else return false;
      return true;
    },
    [endWith, lock],
  );

  const preview = gate.kind === "ready" ? (gate.preview ?? null) : null;
  const refreshHome = useCallback(async () => {
    try {
      const home = await api.getAdvisorHome(preview ? { previewAdvisor: preview } : undefined);
      setGate((g) => (g.kind === "ready" ? { ...g, home } : g));
    } catch (e) {
      lockOn(e);
    }
  }, [lockOn, preview]);

  // The lite access check (token + role; the server's roleFor decides), run by the access-row listener, the end-date
  // timer and the 5-minute fallback poll (src/lib/access-watch.ts). Still an advisor → stay (a moved end date updates
  // the notices and the timer; a changed row, a different scope in the answer, or a refusal from the server reloads the
  // home, so a narrowed scope reaches the open term page); staff → their pages; end date passed → the ended screen; no
  // role → lock and sign out.
  // A 401 locks too. A network error or an outage (round 6 §7): once is nothing (one confirming check follows), twice in
  // a row pauses edits and downloads and blanks protected data until a check succeeds (the server refuses on its own).
  // round 10 (A10): no access watch in a preview (the row is the advisor's; the operator's own access is its own tabs')
  const email = gate.kind === "ready" && !gate.preview ? gate.me.email : null;
  const expiresAt = gate.kind === "ready" && !gate.preview ? (gate.me.advisor?.expiresAt ?? null) : null;
  const grant = gate.kind === "ready" ? gate.me.advisor : null;
  useEffect(() => {
    shownGrant = grant;
  }, [grant]);
  // Round 6 §7: two checks in a row with no answer → controls pause and protected data blanks until one succeeds.
  const [accessUnconfirmed, setAccessUnconfirmed] = useState(false);
  const noteCheck = useCallback((result: CheckResult) => {
    const next = afterCheck(checkState, result);
    checkState = { failures: next.failures, unconfirmed: next.unconfirmed };
    setAccessUnconfirmed(next.unconfirmed);
    if (result === "ok" && retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (next.retry && !retryTimer) {
      retryTimer = setTimeout(() => {
        retryTimer = null;
        retryCheck?.();
      }, CONFIRM_RETRY_MS);
    }
  }, []);
  useEffect(
    () => () => {
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      checkState = CHECK_START;
      changeOwed = createChangeOwed();
    },
    [],
  );
  const shownCanEdit = gate.kind === "ready" ? gate.me.canEdit : null;
  const shownCanDownload = gate.kind === "ready" ? gate.me.canDownload : null;
  useEffect(() => {
    shownPerms = shownCanEdit === null || shownCanDownload === null ? null : { canEdit: shownCanEdit, canDownload: shownCanDownload };
  }, [shownCanEdit, shownCanDownload]);

  const recheck = useCallback(async (why: AccessTrigger | "denied") => {
    let me: Me;
    try {
      // 2026-11-19: the row listener woke it, so the server reads the row itself. Review of #157: so does the retry or
      // poll after a woken check that got no answer.
      const owed = changeOwed.begin(why === "row");
      me = await api.getMe({ lite: true, changed: owed.changed });
      changeOwed.done(owed.mark);
    } catch (e) {
      if (!lockOn(e)) noteCheck(classifyCheckError(e));
      return;
    }
    noteCheck("ok");
    setClientIp(liveFieldsOf(me).clientIp);
    setOffsetMs(liveFieldsOf(me).offsetMs);
    if (me.role === "advisor") {
      const advisor = me.advisor;
      if (!advisor) return;
      const was = shownGrant;
      // round 10 (A6): "every term once it's final" turned on or off moves the scope too
      const scopeMoved =
        !!was &&
        (was.newestTermOnly !== advisor.newestTermOnly || was.autoPublished !== advisor.autoPublished || was.programs.join(",") !== advisor.programs.join(","));
      // a moved end date, or a permission change (round 5: Can edit / Read only, download on / off): the page follows
      // it at once (edit controls, downloads and the screenshot deterrence); a permission change never signs out, and
      // (round 6 §12.2) is told once in plain words
      const { canEdit, canDownload } = me;
      const told = shownPerms ? permissionChangeNotice(shownPerms, { canEdit, canDownload }) : null;
      if (told) {
        shownPerms = { canEdit, canDownload }; // a second check before the re-render doesn't tell it twice
        showToast({ tone: "info", title: told }, 12_000);
      }
      setGate((g) =>
        g.kind === "ready" && (g.me.advisor?.expiresAt !== advisor.expiresAt || g.me.canEdit !== canEdit || g.me.canDownload !== canDownload)
          ? { ...g, me: { ...g.me, advisor, canEdit, canDownload }, home: { ...g.home, ...advisor } }
          : g,
      );
      if (why === "row" || why === "denied" || scopeMoved) await refreshHome();
    } else if (isStaffRole(me.role)) {
      setGate({ kind: "staff" });
      router.replace("/");
    } else if (me.advisorExpiredAt) {
      endWith(expiredMessage(me.advisorExpiredAt));
    } else {
      lock();
    }
  }, [lockOn, router, endWith, lock, refreshHome, noteCheck]);
  useEffect(() => {
    retryCheck = () => void recheck("retry");
    return () => {
      retryCheck = null;
    };
  }, [recheck]);
  useEffect(() => {
    if (!email) return;
    return watchAccess(email, (why) => void recheck(why));
  }, [email, recheck]);
  useEffect(() => watchExpiry(expiresAt, () => void recheck("expiry"), offsetMs), [expiresAt, offsetMs, recheck]);

  const failure = useCallback(
    (e: unknown) => {
      // Not an access denial but still a 403 (a term or student outside the grant) or a 404 (a term deleted): the message
      // stays inline, and the lite check runs at once (and reloads the home, so a term that left the grant leaves the
      // screen) in case the access itself went away.
      // round 10 (A10): a preview has no access of its own to re-check (the operator's check would leave the view)
      if (!lockOn(e) && !preview && e instanceof api.ApiError && (e.status === 403 || e.status === 404)) void recheck("denied");
      return text(e);
    },
    [lockOn, recheck, preview],
  );
  const endPreview = useCallback(() => {
    setPreviewAdvisor(null);
    router.replace("/advisors");
  }, [router]);

  const value = useMemo<AdvisorContextValue | null>(
    () =>
      gate.kind === "ready"
        ? {
            user: gate.user,
            me: gate.me,
            canEdit: gate.me.canEdit && !accessUnconfirmed && !gate.preview,
            canDownload: gate.me.canDownload && !accessUnconfirmed && !gate.preview,
            accessUnconfirmed,
            clientIp,
            home: gate.home,
            refreshHome,
            signOut,
            failure,
            preview: gate.preview ?? null,
            endPreview,
          }
        : null,
    [gate, refreshHome, signOut, failure, accessUnconfirmed, clientIp, endPreview],
  );

  if (gate.kind === "ended") {
    return (
      <GateScreen title="Advisor access ended">
        <Notice tone="warn">{gate.message}</Notice>
        <p className="small muted">
          Signed in as <span className="mono">{gate.email}</span>. Nothing you saw is kept in this browser.
        </p>
        <Button variant="secondary" onClick={() => void signOut()}>
          Sign out
        </Button>
      </GateScreen>
    );
  }
  if (gate.kind === "locked") {
    return (
      <GateScreen title={gate.why === "removed" ? "Advisor access removed" : "Signed out"}>
        <Notice tone={gate.why === "removed" ? "bad" : "warn"}>{gate.why === "removed" ? REMOVED_NOW : SESSION_ENDED}</Notice>
        <p className="small muted">You were signed out. Nothing you saw is kept in this browser.</p>
        <Button variant="secondary" onClick={() => router.replace("/signin")}>
          Sign in again
        </Button>
      </GateScreen>
    );
  }
  if (gate.kind === "denied") {
    return (
      <GateScreen title={gate.removed ? "Advisor access removed" : "No access"}>
        {gate.removed ? (
          <Notice tone="warn">{gate.removed}</Notice>
        ) : (
          <Notice tone="bad">
            <strong className="mono">{gate.email}</strong> is signed in but doesn&apos;t have advisor access. Ask the program office to
            add you on their Advisors tab.
          </Notice>
        )}
        <Button variant="secondary" onClick={() => void signOut()}>
          Sign out and use another account
        </Button>
      </GateScreen>
    );
  }
  if (gate.kind === "error") {
    return (
      <GateScreen title="Couldn't open the advisor view">
        <Notice tone="bad">{gate.message}</Notice>
        <div className="cluster">
          {/* round 10 (A10): a preview that couldn't open (the advisor's access ended, or was removed) */}
          {previewAdvisorOf() && (
            <Button variant="primary" onClick={endPreview}>
              End preview
            </Button>
          )}
          <Button variant="secondary" onClick={() => window.location.reload()}>
            Try again
          </Button>
          <Button variant="ghost" onClick={() => void signOut()}>
            Sign out
          </Button>
        </div>
      </GateScreen>
    );
  }
  if (!value) {
    return (
      <GateScreen title={gate.kind === "staff" ? "Opening the staff pages…" : gate.kind === "signedOut" ? "Signing in…" : "Checking your access…"}>
        <p className="muted" role="status">
          One moment.
        </p>
      </GateScreen>
    );
  }
  return <AdvisorContext.Provider value={value}>{children}</AdvisorContext.Provider>;
}

function GateScreen({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="gate texture-timetable">
      <Panel title={title} eyebrow="Heinz College · Program Scheduler · Advisor view">
        <div className="stack-sm">{children}</div>
      </Panel>
    </main>
  );
}
