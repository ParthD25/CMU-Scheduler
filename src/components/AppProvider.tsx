"use client";
// Auth gate + workflow context for every page under (app).
//   useApp()     -> {user, role, canEdit, canDownload, realDataApproved, terms, term, setTermId, runId, versionId,
//                    currentRun, setRun, refreshTerms, mergeTerm, signOut, liveOn, liveTick, roomsTick, requestsTick, owner,
//                    coOwner, operator, ownerPowers, ownerTransfer, serverOffsetMs, clientIp, accessUnconfirmed, downloadAllowed}
//   useRunData() -> {run, version (meta + assignments + unplaced), dataset (null until the rooms' seats are read),
//                    storedDataset, seatsKey, seats {status, error, retry}, loading, error, refresh}
// Ids live in sessionStorage (src/lib/session.ts); run data is cached in memory per (term, run, version).
import { onAuthStateChanged, signOut as fbSignOut, type User } from "firebase/auth";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  afterCheck,
  BECAME_OWNER,
  CHECK_START,
  classifyCheckError,
  CONFIRM_RETRY_MS,
  liveFieldsOf,
  lockText,
  ownershipNotice,
  recipientLiteView,
  type CheckResult,
  type CheckState,
} from "@/lib/access-state";
import { createChangeOwed, sawChange, watchAccess, watchDeadline, watchOwnerDoc, type AccessTrigger } from "@/lib/access-watch";
import { RECIPIENT_LAG_MS } from "@/lib/countdown";
import * as api from "@/lib/api";
import { installClientErrors, setReportTerm } from "@/lib/client-errors";
import { refetchOnFocus, watchTermLive, type LiveCounter, type LiveDiff } from "@/lib/live-watch";
import { jumpToChange } from "@/lib/glow";
import { LIVE_TOAST_MS, liveToast, markChanged, olderAnswer, unannounced, type LiveEntry } from "@/lib/live-text";
import { showToast } from "@/lib/toast";
import { expiredMessage, removedMessage } from "@/lib/advisors";
import { firebaseAuth, isFirebaseConfigured } from "@/lib/firebase";
import { clearReports } from "@/lib/report-cache";
import { onRoomCapsSaved } from "@/lib/room-caps-signal";
import { thisTermSheet } from "@/lib/rooms";
import { runDataSeats } from "@/lib/seats-now";
import { bindSession, clearSession, setSessionValue, useSessionValue } from "@/lib/session";
import { adoptLegacyCopies } from "@/lib/term-secret";
import { browserTour } from "@/lib/tour";
import { SIGN_IN_WAIT_MS } from "@/lib/signin";
import { mergeTermInto } from "@/lib/term-merge";
import type { Assignment, Dataset, Me, Role, RoomCap, RoomSheet, Run, StaffPerson, Term, TermWithHead, Unplaced, Version, Workspace } from "@/lib/types";
import { Button, Notice, Panel } from "./ui";

export interface AppContextValue {
  user: User;
  role: Role;
  /** Round 5 sharing permissions, kept current by the access listener: edit controls and downloads follow them.
   *  Round 6 §7: both are false while the access can't be confirmed (accessUnconfirmed), so edit, download and email
   *  controls pause; `downloadAllowed` is the permission itself (the screenshot deterrence follows it, not the pause). */
  canEdit: boolean;
  canDownload: boolean;
  downloadAllowed: boolean;
  /** Two access checks in a row got no answer (503, 5xx, offline): controls pause and a banner says why, until one does. */
  accessUnconfirmed: boolean;
  /** Round 6: this account is the App owner (system/owner), and the pending transfer the owner or its recipient sees. */
  owner: boolean;
  /** Round 9: a co-owner (a super admin the App owner picked), and whether this account has the owner-only powers
   *  (the App owner or a co-owner). Handing the app over stays `owner` only. */
  coOwner: boolean;
  /** Round 10 (F2): the platform operator (a server setting): a super admin of every workspace whose owner powers count
   *  in `ownerPowers`; never `owner` (no handover, no choosing co-owners). */
  operator: boolean;
  ownerPowers: boolean;
  ownerTransfer: Me["ownerTransfer"];
  /** serverNow − this browser's clock at the latest answer: countdowns use the server's time, never the browser's. */
  serverOffsetMs: number;
  /** The caller's address as the server saw it on the latest access check (the watermark, §6). */
  clientIp: string | null;
  realDataApproved: boolean;
  workspaces: Workspace[];
  /** The caller's own workspace; the operator's is the open term's (round 10 review: it owns none). */
  currentWorkspaceId: string | null;
  assistantAskEnabled: boolean;
  staff: StaffPerson[];
  terms: TermWithHead[];
  term: TermWithHead | null; // null only when no term exists yet
  setTermId: (termId: string) => void;
  runId: string | null;
  versionId: string | null;
  /** The current run's doc when already known (cached run data, or the term's head run); never fetched for this. */
  currentRun: Run | null;
  setRun: (runId: string | null, versionId: string | null) => void;
  refreshTerms: () => Promise<void>;
  /** Round 9: take a saved term (an autosave's answer) into the term list in place, without a fetch. */
  mergeTerm: (term: Pick<Term, "id"> & Partial<Term>) => void;
  refreshMe: () => Promise<void>;
  signOut: () => Promise<void>;
  /** Live updates (round 5 §4): false when the current term's listener couldn't attach (the shell says so, and the
   *  pages refetch on focus instead). */
  liveOn: boolean;
  /** Moves after someone else's schedule change was loaded (pages with derived lists refetch). */
  liveTick: number;
  /** PR 4b-1: moves when the term's room decisions or the room capacities change (the live counter's `decisions` or
   *  `seats`): the Build page checks its rooms again */
  roomsTick: number;
  /** Moves when the current term's change requests changed (the Advisor changes card refetches). */
  requestsTick: number;
}

export type VersionWithData = Version & { assignments: Assignment[]; unplaced: Unplaced[] };
interface RunEntry {
  data?: { run: Run; version: VersionWithData; dataset: Dataset };
  error?: string;
}
interface RunCache {
  entries: Record<string, RunEntry>;
  load: (key: string, force?: boolean) => void;
  /** The room capacities saved on the Rooms page now, for the term on screen. PR 4a.1: `{caps, error}`, so a page
   *  tells "not read yet" (null, "—" on the Dashboard) from "can't be read" (`error`, said on screen); the last caps read
   *  stay while a re-read fails. null: nothing read for this term yet. `sheet`: this term's file/sheet seats
   *  (`termSheet` from GET /rooms), plus rooms only another term's workbook names when this term has no number for them. */
  roomCaps: { termId: string; caps: RoomCap[] | null; sheet: Pick<RoomSheet, "rooms"> | null; error: unknown } | null;
  /** PR 4a.1 review: read the term's room capacities again now (a page's Try again after a failed read) */
  retrySeats: () => void;
}

const ID_OK = /^[A-Za-z0-9]{1,64}$/;
const runStore: Record<string, RunEntry> = {};
let pushPrime: ((key: string, data: NonNullable<RunEntry["data"]>) => void) | null = null;
/** Student data cached in this tab (run data, datasets and engine reports) goes when the session does. */
const forgetRunData = () => {
  for (const k of Object.keys(runStore)) delete runStore[k];
  clearReports();
};

/** Seed the in-tab run cache so a new version is on screen without a refetch. */
export function primeRunData(key: string, data: NonNullable<RunEntry["data"]>): void {
  runStore[key] = { data };
  pushPrime?.(key, data);
}
/** A run's version as a live update or an own write left it in this tab ("term/run/version"), or undefined. */
export const primedRunData = (key: string): RunEntry["data"] | undefined => runStore[key]?.data;

const AppContext = createContext<AppContextValue | null>(null);
const RunCacheContext = createContext<RunCache | null>(null);

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp() must be used inside <AppProvider>.");
  return ctx;
}

/** Same as useApp() but null outside the provider (e.g. on /signin). */
export const useAppMaybe = () => useContext(AppContext);

const message = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");

type Gate =
  | { kind: "loading" }
  | { kind: "signedOut" }
  | { kind: "denied"; email: string; ended?: string; removed?: string; message?: string }
  | { kind: "advisor" }
  | { kind: "error"; message: string }
  /** Round 6: the open tab locked for an ownership reason (moved on, or a re-created account): the screen says which. */
  | { kind: "locked"; message: string }
  | { kind: "ready"; user: User; me: Me };

let boot: { gate: Extract<Gate, { kind: "ready" }>; terms: TermWithHead[]; staff: StaffPerson[] } | null = null;

export function AppProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [gate, setGate] = useState<Gate>(() =>
    boot?.gate
      ? boot.gate
      : isFirebaseConfigured
        ? { kind: "loading" }
        : { kind: "error", message: "Sign-in is not configured: set the NEXT_PUBLIC_FIREBASE_* variables." },
  );
  const [terms, setTerms] = useState<TermWithHead[] | null>(() => boot?.terms ?? null);
  const [termsError, setTermsError] = useState<string | null>(null);
  const [staff, setStaff] = useState<StaffPerson[]>(() => boot?.staff ?? []);
  const termId = useSessionValue("termId");
  const runId = useSessionValue("runId");
  const versionId = useSessionValue("versionId");
  // Round 6: the watermark's IP and the server-time offset, refreshed by every /api/me answer (full and lite).
  const [live, setLive] = useState(() => ({ clientIp: boot?.gate.me.clientIp ?? null, offsetMs: 0 }));
  const takeLive = useCallback((me: Me) => {
    const next = liveFieldsOf(me);
    // the offset moves by milliseconds with every answer: only a real change re-renders (and re-arms the timer)
    setLive((cur) => (cur.clientIp === next.clientIp && Math.abs(cur.offsetMs - next.offsetMs) < 1_000 ? cur : next));
  }, []);
  /** True from a lock (ownership moved, a re-created account) until the person leaves the lock screen: the sign-out
   *  that follows must not replace the screen with the sign-in page. */
  const locked = useRef(false);
  const authUid = useRef(boot?.gate.user.uid ?? null);
  const [entries, setEntries] = useState<Record<string, RunEntry>>(() => ({ ...runStore }));
  const inflight = useRef(new Set<string>());
  const datasets = useRef(new Map<string, Promise<Dataset>>());

  // ---- terms ----
  const refreshTerms = useCallback(async () => {
    const uid = firebaseAuth().currentUser?.uid;
    if (!uid) return;
    try {
      const result = await api.listTerms();
      if (firebaseAuth().currentUser?.uid !== uid) return;
      setTerms(result.terms);
      setTermsError(null);
    } catch (e) {
      if (firebaseAuth().currentUser?.uid === uid) setTermsError(message(e));
    }
  }, []);
  const mergeTerm = useCallback((next: Pick<Term, "id"> & Partial<Term>) => setTerms((ts) => mergeTermInto(ts, next)), []);

  // ---- auth: Firebase session -> /api/me -> role -> terms ----
  useEffect(() => {
    if (!isFirebaseConfigured) return;
    let seq = 0;
    return onAuthStateChanged(firebaseAuth(), (user) => {
      const mine = ++seq;
      const uid = user?.uid ?? null;
      if (uid !== authUid.current) {
        authUid.current = uid;
        boot = null;
        forgetRunData();
        setTerms(null);
        setTermsError(null);
        setStaff([]);
        setEntries({});
        inflight.current = new Set();
        datasets.current = new Map();
        if (uid) setGate({ kind: "loading" });
      }
      bindSession(uid);
      if (!user) {
        forgetRunData(); // also when Firebase ends the session itself (a revoked sign-in)
        if (locked.current) return; // the lock screen stays; its button goes to the sign-in page
        setGate({ kind: "signedOut" });
        router.replace("/signin");
        return;
      }
      api.getMe().then(
        (me) => {
          if (mine !== seq) return;
          takeLive(me);
          // An advisor (brief 4) has their own view; this staff app would only meet 403s.
          if (me.role === "advisor") {
            setGate({ kind: "advisor" });
            router.replace("/advisor");
            return;
          }
          const ended = me.advisorExpiredAt ? expiredMessage(me.advisorExpiredAt) : undefined;
          const removed = me.advisorRemovedAt ? removedMessage(me.advisorRemovedAt) : undefined;
          // round 6: the former owner, or the owner's address from a re-created account, is told which
          const message = lockText({ accessCode: me.accessCode, ownershipMovedTo: me.ownershipMovedTo }) ?? undefined;
          setGate(me.role ? { kind: "ready", user, me } : { kind: "denied", email: me.email || user.email || "", ended, removed, message });
          if (me.role) {
            setStaff(me.staff ?? []);
            void refreshTerms();
            // round 11: the walkthrough opens once per sign-in (this tab's latch) for someone who hasn't finished or
            // dismissed it; AppShell renders the dialog and marks it done on any close. A re-check never reopens it.
            if (me.tourDone === false && !browserTour().autoShown()) {
              browserTour().markAutoShown();
              browserTour().open();
            }
          }
        },
        (e) => mine === seq && setGate({ kind: "error", message: message(e) }),
      );
    });
  }, [router, refreshTerms, takeLive]);
  const ready = gate.kind === "ready";
  useEffect(() => {
    if (ready) void api.warmEngine();
  }, [ready]);
  // round 10 (F3): this tab's uncaught errors (and engine calls that failed: api.engine) go to the error log while
  // someone with a role is signed in
  useEffect(() => (ready ? installClientErrors(api.sendErrorReport) : undefined), [ready]);
  // round 2 H: what an older build left on this device for this account (legacy-copies.ts) is adopted for the terms
  // the server let it open, each only when it matches its term's verifier
  useEffect(() => {
    if (ready && terms) for (const t of terms) void adoptLegacyCopies(t);
  }, [ready, terms]);
  useEffect(() => {
    if (gate.kind === "ready" && terms) boot = { gate, terms, staff };
    if (gate.kind === "signedOut" || gate.kind === "denied" || gate.kind === "advisor" || gate.kind === "locked") {
      boot = null;
      browserTour().reset(); // round 11: a colleague signing in on this tab gets their own walkthrough
    }
  }, [gate, terms, staff]);

  const term = terms?.find((t) => t.id === termId) ?? null;
  // 2026-11-09: the owner's Logs say which term a tab's failure happened in (its id only)
  const shownTermId = term?.id ?? null;
  useEffect(() => setReportTerm(shownTermId), [shownTermId]);

  // Session term missing or gone -> latest open term (the list is newest first), else the first one.
  // A term whose run is unset adopts its head run once one exists.
  useEffect(() => {
    if (!terms?.length) return;
    const current = terms.find((t) => t.id === termId);
    if (!current) selectTerm(terms.find((t) => t.status === "open") ?? terms[0]);
    else if (!runId && current.headRunId) selectTerm(current);
  }, [terms, termId, runId]);

  const setTermId = useCallback(
    (id: string) => {
      const next = terms?.find((t) => t.id === id);
      // the term already on screen: nothing to forget (a change event for the same value would otherwise clear the
      // Upload draft under a page that never remounts, and its next check would find no files to validate)
      if (!next || next.id === termId) return;
      clearSession(); // forget files, run ids and acknowledgements of the previous term
      selectTerm(next);
    },
    [terms, termId],
  );

  const setRun = useCallback((r: string | null, v: string | null) => {
    setSessionValue("runId", r);
    setSessionValue("versionId", v);
  }, []);

  const refreshMe = useCallback(async () => {
    const uid = firebaseAuth().currentUser?.uid;
    const me = await api.getMe();
    if (firebaseAuth().currentUser?.uid !== uid) return;
    takeLive(me);
    setStaff(me.staff ?? []);
    if (gate.kind === "ready" && !me.role) {
      boot = null;
      await fbSignOut(firebaseAuth());
      return;
    }
    // the whole answer (round 6: a new App owner's workspaces, the owner flag, the pending transfer)
    if (me.role && me.role !== "advisor") setGate((g) => (g.kind === "ready" ? { ...g, me } : g));
  }, [gate.kind, takeLive]);

  const signOut = useCallback(async () => {
    boot = null;
    forgetRunData();
    clearSession();
    await fbSignOut(firebaseAuth());
  }, []);

  // Access check: the lite /api/me (token + role only; the server's roleFor decides), run within a second of a change
  // to this person's access row, and by the 5-minute fallback poll (src/lib/access-watch.ts; staff rows have no end
  // date). Removed, lowered (round 4b revokes the session, so the check answers 401) or signed out elsewhere → the pages
  // unmount first (nothing refetches with a dead sign-in), cached student data goes, then Firebase signs out and the
  // sign-out handler clears the session; turned advisor → the advisor view; a higher staff role (editor → admin), or a
  // lower one the check sees before the revoke lands → the pages follow it at once. (A 4 s full poll once read the whole
  // staff list and access log each time and burned the Firestore daily quota in ~15 minutes.)
  // Round 6: the same check also (a) locks the App owner's tab when ownership moves on, with the sentence that says so
  // (the owner-doc listener and a one-shot timer at the transfer's effective time trigger it, below), (b) tells the
  // recipient "You're now the App owner." and reloads their workspaces and terms, (c) refreshes the watermark's IP and
  // the server-time offset, and (d) fails closed: two checks in a row with no answer (503, 5xx, offline) pause edit,
  // download and email controls and blank protected data until one succeeds (src/lib/access-state.ts).
  const email = gate.kind === "ready" ? gate.me.email : null;
  /** The tab as the last answer left it, for the check's callbacks (written after each render). */
  const shownMe = useRef<Me | null>(null);
  useEffect(() => {
    shownMe.current = gate.kind === "ready" ? gate.me : null;
  });
  const offsetRef = useRef(live.offsetMs);
  useEffect(() => {
    offsetRef.current = live.offsetMs;
  }, [live.offsetMs]);
  const lockOut = useCallback(async (lockMessage: string | null = null) => {
    boot = null;
    forgetRunData();
    if (lockMessage) {
      locked.current = true;
      setGate({ kind: "locked", message: lockMessage });
    } else {
      setGate({ kind: "signedOut" });
    }
    await fbSignOut(firebaseAuth()).catch(() => undefined);
  }, []);
  /** The lock screen's sentence after a denial: the server's own words for a former owner (403 ownership_transferred),
   *  or what the tab knew when a 401 came first (lockText); null for an ordinary removal. */
  const lockMessageFor = useCallback((e: unknown): string | null => {
    if (e instanceof api.ApiError && e.status === 403 && e.code === "ownership_transferred") return e.message;
    const was = shownMe.current;
    return lockText({ wasOwner: !!was?.owner, ownerTransfer: was?.ownerTransfer ?? null, offsetMs: offsetRef.current });
  }, []);
  const [accessUnconfirmed, setAccessUnconfirmed] = useState(false);
  const checkState = useRef<CheckState>(CHECK_START);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recheckRef = useRef<(why: AccessTrigger) => Promise<void>>(async () => undefined);
  const [changeOwed] = useState(createChangeOwed);
  const noteCheck = useCallback((result: CheckResult) => {
    const next = afterCheck(checkState.current, result);
    checkState.current = { failures: next.failures, unconfirmed: next.unconfirmed };
    setAccessUnconfirmed(next.unconfirmed);
    if (result === "ok" && retryTimer.current) {
      clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
    if (next.retry && !retryTimer.current) {
      retryTimer.current = setTimeout(() => {
        retryTimer.current = null;
        void recheckRef.current("retry");
      }, CONFIRM_RETRY_MS);
    }
  }, []);
  useEffect(
    () => () => {
      if (retryTimer.current) clearTimeout(retryTimer.current);
    },
    [],
  );
  /** Take an answer's role, permissions and ownership fields into the tab, and tell a change of ownership ONCE (two
   *  checks landing together, the row listener and the transfer timer, see the same `was`). A full answer replaces the
   *  whole `me` (a new owner's workspaces). */
  const adopt = useCallback(
    async (next: Me, { full = false } = {}) => {
      const was = shownMe.current;
      const notice = was ? ownershipNotice(was, next) : null;
      const { role, canEdit, canDownload, owner, ownerTransfer, clientIp } = next;
      const coOwner = next.coOwner === true;
      const operator = next.operator === true;
      if (was) shownMe.current = { ...was, owner, ownerTransfer };
      const sameTransfer = (a: Me["ownerTransfer"], b: Me["ownerTransfer"]) => (a?.id ?? null) === (b?.id ?? null) && (a?.effectiveAt ?? null) === (b?.effectiveAt ?? null);
      setGate((g) =>
        g.kind !== "ready"
          ? g
          : full
            ? { ...g, me: next }
            : g.me.role !== role ||
                g.me.canEdit !== canEdit ||
                g.me.canDownload !== canDownload ||
                g.me.owner !== owner ||
                (g.me.coOwner === true) !== coOwner ||
                (g.me.operator === true) !== operator ||
                !sameTransfer(g.me.ownerTransfer, ownerTransfer) ||
                g.me.clientIp !== clientIp
              ? { ...g, me: { ...g.me, role, canEdit, canDownload, owner, coOwner, operator, ownerTransfer, clientIp } }
              : g,
      );
      if (notice === BECAME_OWNER) {
        // the completed transfer moved the previous owner's workspaces to this account: the full answer and the terms
        showToast({ tone: "ok", title: BECAME_OWNER, text: "Settings › System and Ownership are yours now." }, 15_000);
        if (!full) await refreshMe().catch(() => undefined);
        await refreshTerms();
      } else if (notice) {
        showToast({ tone: "info", title: notice }, 12_000);
      }
    },
    [refreshMe, refreshTerms],
  );
  /** The recipient's tab confirms with a full /api/me (it always reads the owner doc) what a lite answer left out. At the
   *  effective time, when the full answer still shows the transfer due, one more check 2 s later lets the instance that
   *  has just read the doc run the completion (bounded: once per timer). */
  const lastConfirm = useRef(0);
  const confirmTransfer = useCallback(
    async (atDeadline: boolean) => {
      lastConfirm.current = Date.now();
      let full: Me;
      try {
        full = await api.getMe();
      } catch {
        return; // the next check tries again
      }
      takeLive(full);
      if (!full.role || full.role === "advisor") return; // the next lite check deals with these
      setStaff(full.staff ?? []);
      await adopt(full, { full: true });
      if (atDeadline && !full.owner && full.ownerTransfer) setTimeout(() => void recheckRef.current("retry"), 2_000);
    },
    [adopt, takeLive],
  );
  const recheck = useCallback(async (why: AccessTrigger = "poll") => {
    let me: Me;
    try {
      // 2026-11-19 (review of #142): a check the row (or owner doc) listener woke has the server read the row itself.
      // Review of #157: so does the retry or poll after a woken check that got no answer.
      const owed = changeOwed.begin(sawChange(why));
      me = await api.getMe({ lite: true, changed: owed.changed });
      changeOwed.done(owed.mark);
    } catch (e) {
      const result = classifyCheckError(e);
      if (result === "denied") await lockOut(lockMessageFor(e));
      else noteCheck(result);
      return;
    }
    noteCheck("ok");
    takeLive(me);
    if (me.role === "advisor") {
      // a staff row turned into an advisor row: every program's data goes now (the session store too: the same
      // Firebase user stays signed in, so bindSession would keep it); the staff pages would only 403
      boot = null;
      forgetRunData();
      clearSession();
      setGate({ kind: "advisor" });
      router.replace("/advisor");
    } else if (!me.role) {
      await lockOut(lockText({ accessCode: me.accessCode, ownershipMovedTo: me.ownershipMovedTo }));
    } else {
      // a higher or lower staff role, or a permission change (round 5: Read only, download on/off): the pages follow
      // it at once; a downgrade to viewer also revokes the session, so the next request signs out. Round 6: the owner
      // flag and the pending transfer follow too, and a change of ownership is told once; for the recipient a lite
      // answer that leaves the transfer out is confirmed with a full one first (recipientLiteView).
      const view = recipientLiteView(shownMe.current, me, { trigger: why, sinceConfirmMs: Date.now() - lastConfirm.current });
      await adopt({ ...me, ownerTransfer: view.ownerTransfer });
      if (view.confirm) await confirmTransfer(why === "transfer");
    }
  }, [router, lockOut, lockMessageFor, noteCheck, takeLive, adopt, confirmTransfer, changeOwed]);
  useEffect(() => {
    recheckRef.current = recheck;
  }, [recheck]);
  useEffect(() => {
    if (!email) return;
    return watchAccess(email, (why) => void recheck(why));
  }, [email, recheck]);
  // Round 6 §2.4: the App owner's tab also listens to system/owner (a change, or the permission-denied error once the
  // doc names someone else, runs the check at once), and the owner's and the recipient's tabs run one check a second
  // after a pending transfer's effective time (server clock), so the old owner's tab locks even if nobody else is active.
  const ownerUid = gate.kind === "ready" && gate.me.owner ? gate.user.uid : null;
  useEffect(() => {
    if (!ownerUid) return;
    return watchOwnerDoc(ownerUid, () => void recheck("owner"));
  }, [ownerUid, recheck]);
  const dueAt = gate.kind === "ready" ? (gate.me.ownerTransfer?.effectiveAt ?? null) : null;
  // the recipient's tab checks a little after the old owner's, so the two don't collide on the completion
  const dueLag = gate.kind === "ready" && !gate.me.owner ? RECIPIENT_LAG_MS : 0;
  useEffect(() => {
    if (!dueAt) return;
    return watchDeadline(dueAt, live.offsetMs, () => void recheck("transfer"), dueLag);
  }, [dueAt, dueLag, live.offsetMs, recheck]);

  // ---- live updates (round 5 §4): the current term's change counter → a refetch through the server ----
  const [liveOff, setLiveOff] = useState<string | null>(null); // the term whose listener couldn't attach
  const [liveTick, setLiveTick] = useState(0);
  const [requestsTick, setRequestsTick] = useState(0);
  // PR 4a.1: the room capacities read again (the term's `seats` counter moved, or the window got focus back)
  const [seatsTick, setSeatsTick] = useState(0);
  // PR 4b-1: the room decisions or the capacities changed: the Build page's room check runs again
  const [roomsTick, setRoomsTick] = useState(0);
  /** What the tab shows right now, for the live handler (read in callbacks, written after each render). */
  const shown = useRef<{ termId: string | null; headRunId: string | null; runId: string | null; versionId: string | null }>({
    termId: null,
    headRunId: null,
    runId: null,
    versionId: null,
  });
  const liveTermId = gate.kind === "ready" ? (terms?.find((t) => t.id === termId)?.id ?? null) : null;
  /** The newest head a live refetch has answered (the toast's click goes there, never to an older one). */
  const newestHead = useRef<{ runId: string; versionId: string; number: number } | null>(null);
  useEffect(() => {
    const t = terms?.find((x) => x.id === termId) ?? null;
    shown.current = { termId: t?.id ?? null, headRunId: t?.headRunId ?? null, runId, versionId };
  });
  // the live toast's click (round 6.1 fix 3): to the page that shows the newest change, with its cell glowing again.
  // `toHead` first moves a tab that stayed on an older version (one with no run data loaded, such as the home page):
  // the change is only on the head version.
  const jumpTo = useCallback(
    (e: LiveEntry | undefined, toHead?: () => void) =>
      e
        ? () => {
            toHead?.();
            jumpToChange(e, "staff", (path) => router.push(path));
          }
        : undefined,
    [router],
  );
  const onLive = useCallback(
    async (diff: LiveDiff, counter: LiveCounter) => {
      const cur = shown.current;
      if (!cur.termId) return;
      if (diff.requests) setRequestsTick((n) => n + 1);
      if (diff.seats) setSeatsTick((n) => n + 1);
      if (diff.seats || diff.decisions) setRoomsTick((n) => n + 1);
      const newRun = !!counter.headRunId && counter.headRunId !== cur.headRunId;
      if (diff.other || newRun) await refreshTerms(); // final, undo final, archive, a new build or restore
      if (!diff.schedule || !counter.headRunId || !counter.headVersionId) return;
      const onHeadRun = cur.runId === cur.headRunId;
      if (newRun) {
        // someone built or restored a new run: follow it only from the old head (a page on an older run stays put)
        if (onHeadRun) setRun(counter.headRunId, counter.headVersionId);
        setLiveTick((n) => n + 1);
        return;
      }
      if (cur.runId !== counter.headRunId || cur.versionId === counter.headVersionId) return; // another run, or our own write
      const entry = cur.versionId ? runStore[`${cur.termId}/${cur.runId}/${cur.versionId}`]?.data : undefined;
      const wasOnHead = !!entry && entry.run.headVersionId === cur.versionId;
      try {
        const res = await api.getStaffLive(cur.termId, { run: counter.headRunId, version: counter.headVersionId, since: cur.versionId });
        if (res.newRun) {
          await refreshTerms();
          return;
        }
        // two refetches were in flight and the older one landed last: a newer head is already on screen
        const after = shown.current;
        const shownRun = after.versionId ? runStore[`${after.termId}/${after.runId}/${after.versionId}`]?.data?.run : undefined;
        if (shownRun && olderAnswer({ id: shownRun.id, versionNumber: shownRun.versionCounter }, { id: res.headRunId, versionNumber: res.version.number })) {
          const late = unannounced(res.lastChanges.entries); // its changes are on screen through the newer answer: told once
          markChanged(late);
          const t = liveToast(late, 0);
          if (t) showToast({ tone: "info", ...t, onClick: jumpTo(late[0]) }, LIVE_TOAST_MS);
          return;
        }
        if (entry) {
          // the run doc only moved its head, count and summary: patched here, not read again
          const run = { ...entry.run, headVersionId: res.version.id, versionCounter: res.version.number, summary: res.version.summary };
          primeRunData(`${cur.termId}/${run.id}/${res.version.id}`, { run, version: res.version, dataset: entry.dataset });
          // patch the cached copy of the version on screen too, so a page still on it knows the head moved
          runStore[`${cur.termId}/${run.id}/${cur.versionId}`] = { data: { ...entry, run } };
        }
        if (wasOnHead) setRun(counter.headRunId, res.version.id);
        const fresh = unannounced(res.lastChanges.entries);
        markChanged(fresh);
        const toast = liveToast(fresh, res.lastChanges.others);
        newestHead.current = { runId: res.headRunId, versionId: res.version.id, number: res.version.number };
        // a toast lives 12 s: by the click a newer head may have arrived; the click moves the tab to the newest head
        // this handler has seen, and never back to an older version
        const toHead = () => {
          const latest = newestHead.current;
          const now = shown.current;
          const onScreen = now.versionId ? runStore[`${now.termId}/${now.runId}/${now.versionId}`]?.data?.version : undefined;
          if (!latest || (onScreen && now.runId === latest.runId && onScreen.number >= latest.number)) return;
          setRun(latest.runId, latest.versionId);
        };
        if (toast) showToast({ tone: "info", ...toast, onClick: jumpTo(fresh[0], toHead) }, LIVE_TOAST_MS);
        setLiveTick((n) => n + 1);
      } catch {
        // a failed refetch changes nothing on screen; the next change or a focus tries again
      }
    },
    [refreshTerms, setRun, jumpTo],
  );
  useEffect(() => {
    if (!liveTermId) return;
    let fallback = () => undefined as void;
    const stop = watchTermLive(
      liveTermId,
      "all",
      (diff, counter) => void onLive(diff, counter),
      () => {
        // rules not deployed yet (or no Firestore client): say so, and refetch on focus (never a polling loop)
        setLiveOff(liveTermId);
        fallback = refetchOnFocus(() => {
          void refreshTerms();
          setRequestsTick((n) => n + 1);
          setLiveTick((n) => n + 1);
        });
      },
    );
    return () => {
      stop();
      fallback();
    };
  }, [liveTermId, onLive, refreshTerms]);

  /** The error screen's way back in: forget everything, sign out, and go to the real sign-in page. */
  const signInAgain = useCallback(async () => {
    await signOut().catch(() => undefined);
    router.replace("/signin");
  }, [signOut, router]);

  // ---- run data cache: (term, run, version) -> run + version blobs + dataset ----
  const entriesRef = useRef(entries);
  useEffect(() => {
    entriesRef.current = entries;
    Object.assign(runStore, entries);
  }, [entries]);
  useEffect(() => {
    pushPrime = (key, data) => setEntries((e) => ({ ...e, [key]: { data } }));
    return () => {
      pushPrime = null;
    };
  }, []);

  const load = useCallback((key: string, force = false) => {
    const uid = authUid.current;
    if (!uid) return;
    const pending = inflight.current;
    const datasetsForUser = datasets.current;
    const [t, r, v] = key.split("/");
    if (!ID_OK.test(t) || !ID_OK.test(r) || !ID_OK.test(v)) {
      setEntries((e) => ({ ...e, [key]: { error: "This run id is not valid. Pick the term again." } }));
      return;
    }
    // runStore too: primeRunData writes it at once, entriesRef only after the next render (a page that moves to a primed
    // version in the same tick would otherwise fetch the run and version again)
    if (pending.has(key) || (!force && (entriesRef.current[key] || runStore[key]?.data))) return;
    pending.add(key);
    if (force)
      setEntries((e) => {
        const next = { ...e };
        delete next[key];
        delete runStore[key];
        return next;
      });
    (async () => {
      const [{ run }, data] = await Promise.all([api.getRun(t, r), api.getVersion(t, r, v)]);
      if (authUid.current !== uid) return null;
      const dsKey = `${t}/${run.datasetId}`;
      let ds = datasetsForUser.get(dsKey);
      if (!ds) {
        ds = api.getDataset(t, run.datasetId).then((d) => d.dataset);
        datasetsForUser.set(dsKey, ds);
        ds.catch(() => datasetsForUser.delete(dsKey));
      }
      const version = { ...data.version, assignments: data.assignments, unplaced: data.unplaced };
      const dataset = await ds;
      return { run, version, dataset };
    })().then(
      (data) => {
        if (!data || authUid.current !== uid) return;
        runStore[key] = { data };
        setEntries((e) => ({ ...e, [key]: { data } }));
      },
      (e) => {
        if (authUid.current !== uid) return;
        const err = { error: message(e) };
        runStore[key] = err;
        setEntries((prev) => ({ ...prev, [key]: err }));
      },
    ).finally(() => pending.delete(key));
  }, []);
  // PR 4a review finding 2 (2026-11-10): the term's saved room capacities, read when the term is opened and kept by
  // every save in this tab (room-caps-signal.ts), so every page that reads a run through useRunData sees each room's
  // seats as a save on it is held to (store.ts withSeatsNow). PR 4a.1: read again when the term's `seats` counter moves
  // (a colleague's change, or this person's in another tab: rooms-store.ts and createDataset bump every live term of
  // the workspace) and when the window gets focus again (at most once per LIVE_FOCUS_GAP_MS), so a lowered room reaches
  // an open tab. A failed read keeps the caps read before and says why (`error`); the Dashboard reads these instead of
  // its own. PR #153: a Room capacity workbook saved in this tab updates `sheet` and leaves `caps`.
  const [roomCaps, setRoomCapsNow] = useState<RunCache["roomCaps"]>(null);
  const capsTermId = gate.kind === "ready" ? (term?.id ?? null) : null;
  useEffect(() => {
    if (!capsTermId) return;
    let live = true;
    api.getRoomCaps(capsTermId).then(
      (r) =>
        live &&
        setRoomCapsNow({
          termId: capsTermId,
          caps: r.roomCaps,
          sheet: thisTermSheet(r.termSheet ?? r.roomSheet, capsTermId),
          error: null,
        }),
      // unreadable: the caps (and sheet) read before stay (none: every save still reads the saved ones itself); the pages say why
      (e) => live && setRoomCapsNow((cur) => ({ termId: capsTermId, caps: cur?.termId === capsTermId ? cur.caps : null, sheet: cur?.termId === capsTermId ? cur.sheet : null, error: e })),
    );
    const off = onRoomCapsSaved((t, caps, sheet) => {
      if (t !== capsTermId) return;
      setRoomCapsNow((cur) => {
        const same = cur?.termId === t;
        // a caps-only save before GET /rooms lands, or while caps are still null after a failed GET, must not mark
        // seats ready with sheet null (the run's own seats). Keep the error while caps are still null.
        if (sheet === undefined && (!same || cur.caps === null)) return cur;
        const nextCaps = caps !== undefined ? caps : same ? cur.caps : null;
        return {
          termId: t,
          caps: nextCaps,
          sheet: sheet !== undefined ? sheet : same ? cur.sheet : null,
          error: nextCaps === null && same ? cur.error : null,
        };
      });
    });
    return () => {
      live = false;
      off();
    };
  }, [capsTermId, seatsTick]);
  useEffect(() => (capsTermId ? refetchOnFocus(() => setSeatsTick((n) => n + 1)) : undefined), [capsTermId]);
  const retrySeats = useCallback(() => setSeatsTick((n) => n + 1), []);
  const runCache = useMemo(() => ({ entries, load, roomCaps, retrySeats }), [entries, load, roomCaps, retrySeats]);

  const currentRun =
    (term && runId && versionId ? entries[`${term.id}/${runId}/${versionId}`]?.data?.run : undefined) ??
    (term?.headRun && term.headRun.id === runId ? term.headRun : null);

  const value = useMemo<AppContextValue | null>(
    () =>
      gate.kind === "ready" && terms
        ? {
            user: gate.user,
            role: gate.me.role as Role,
            canEdit: gate.me.canEdit !== false && !accessUnconfirmed,
            canDownload: gate.me.canDownload !== false && !accessUnconfirmed,
            downloadAllowed: gate.me.canDownload !== false,
            accessUnconfirmed,
            owner: gate.me.owner === true,
            coOwner: gate.me.coOwner === true,
            operator: gate.me.operator === true,
            // round 10 (F2): the platform operator has the owner powers too (Settings › System), never `owner`
            ownerPowers: gate.me.owner === true || gate.me.coOwner === true || gate.me.operator === true,
            ownerTransfer: gate.me.ownerTransfer ?? null,
            serverOffsetMs: live.offsetMs,
            clientIp: live.clientIp,
            realDataApproved: gate.me.realDataApproved,
            workspaces: gate.me.workspaces ?? [],
            // round 10 review: the operator owns no workspace (the server answers null), so its tab's is the open term's
            currentWorkspaceId: gate.me.operator === true ? (term?.workspaceId ?? null) : (gate.me.currentWorkspaceId ?? null),
            assistantAskEnabled: !!gate.me.assistantAskEnabled,
            staff,
            terms,
            term,
            setTermId,
            runId,
            versionId,
            currentRun,
            setRun,
            refreshTerms,
            mergeTerm,
            refreshMe,
            signOut,
            liveOn: liveOff !== term?.id,
            liveTick,
            roomsTick,
            requestsTick,
          }
        : null,
    [gate, terms, term, setTermId, runId, versionId, currentRun, setRun, refreshTerms, mergeTerm, refreshMe, signOut, staff, liveOff, liveTick, roomsTick, requestsTick, accessUnconfirmed, live],
  );

  if (gate.kind === "locked") {
    return (
      <GateScreen title="Signed out">
        <Notice tone="warn">{gate.message}</Notice>
        <p className="small muted">This tab was signed out. Nothing you saw is kept in this browser.</p>
        <Button
          variant="secondary"
          onClick={() => {
            locked.current = false;
            router.replace("/signin");
          }}
        >
          Go to the sign-in page
        </Button>
      </GateScreen>
    );
  }
  if (gate.kind === "denied") {
    return (
      <GateScreen title={gate.ended ? "Advisor access ended" : gate.removed ? "Advisor access removed" : "No access"}>
        {gate.ended || gate.removed || gate.message ? (
          <Notice tone="warn">{gate.ended ?? gate.removed ?? gate.message}</Notice>
        ) : (
          <Notice tone="bad">
            <strong className="mono">{gate.email}</strong> is signed in but doesn&apos;t have access. Ask the person who
            manages access for this tool to add you.
          </Notice>
        )}
        <Button variant="secondary" onClick={() => void signOut()}>
          Sign out and use another account
        </Button>
      </GateScreen>
    );
  }
  if (gate.kind === "error" || (ready && termsError && !terms)) {
    return (
      <GateScreen title="Couldn't open the scheduler">
        <Notice tone="bad">{gate.kind === "error" ? gate.message : termsError}</Notice>
        <div className="cluster">
          <Button variant="secondary" onClick={() => window.location.reload()}>
            Try again
          </Button>
          <Button variant="primary" onClick={() => void signInAgain()}>
            Sign in again
          </Button>
          <Button variant="ghost" onClick={() => void signOut()}>
            Sign out
          </Button>
        </div>
        <p className="small muted">
          If this says the daily database limit was reached, the tool is back after midnight Pacific; nothing is lost.
        </p>
      </GateScreen>
    );
  }
  if (!value) {
    if (gate.kind === "signedOut") {
      return <SignedOutGate />;
    }
    return (
      <AppSkeleton
        status={gate.kind === "ready" ? "Loading terms…" : gate.kind === "advisor" ? "Opening the advisor view…" : "Checking your access…"}
      />
    );
  }
  return (
    <AppContext.Provider value={value}>
      <RunCacheContext.Provider value={runCache}>{children}</RunCacheContext.Provider>
    </AppContext.Provider>
  );
}

function selectTerm(t: TermWithHead) {
  setSessionValue("termId", t.id);
  setSessionValue("runId", t.headRunId);
  setSessionValue("versionId", t.headRun?.headVersionId ?? null);
}

function SignedOutGate() {
  const router = useRouter();
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setStuck(true), SIGN_IN_WAIT_MS);
    return () => window.clearTimeout(t);
  }, []);
  if (!stuck) {
    return (
      <GateScreen title="Signing in…">
        <p className="muted" role="status">
          Taking you to the sign-in page.
        </p>
      </GateScreen>
    );
  }
  return (
    <GateScreen title="Sign-in stalled">
      <Notice tone="bad">Nothing came back from Google. You can try again.</Notice>
      <Button variant="primary" onClick={() => router.replace("/signin")}>
        Try again
      </Button>
    </GateScreen>
  );
}

function GateScreen({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="gate texture-timetable">
      <Panel title={title} eyebrow="Heinz College · Program Scheduler">
        <div className="stack-sm">{children}</div>
      </Panel>
    </main>
  );
}

function AppSkeleton({ status }: { status: string }) {
  return (
    <div className="app" aria-busy="true">
      <aside className="spine" aria-hidden>
        <div className="spine-inner">
          <div className="spine-brand">
            <p className="spine-eyebrow">Carnegie Mellon University</p>
            <p className="spine-college">Heinz College</p>
            <p className="spine-product">Program Scheduler</p>
          </div>
          <div className="app-skel-nav">
            <span className="app-skel-bar" />
            <span className="app-skel-bar" />
            <span className="app-skel-bar" />
            <span className="app-skel-bar" />
          </div>
        </div>
      </aside>
      <div className="app-skel-main">
        <p className="small muted" role="status">
          {status}
        </p>
        <span className="app-skel-bar app-skel-bar--wide" />
        <span className="app-skel-bar app-skel-bar--mid" />
        <div className="app-skel-cards">
          <span className="app-skel-card" />
          <span className="app-skel-card" />
          <span className="app-skel-card" />
        </div>
        <span className="app-skel-bar app-skel-bar--wide" />
        <span className="app-skel-bar" />
      </div>
    </div>
  );
}

const noop = () => undefined;

/** PR 4a.1: the term's room capacities with why they are missing: `caps` null while loading or when never read,
 *  `error` the failed read (the daily database limit, say: quota-text.ts quotaReached); `retry` reads them again. */
export function useRoomCapsState(): { caps: RoomCap[] | null; sheet: Pick<RoomSheet, "rooms"> | null; error: unknown; retry: () => void } {
  const { term } = useApp();
  const cache = useContext(RunCacheContext);
  const roomCaps = cache?.roomCaps;
  const retry = cache?.retrySeats ?? noop;
  return term && roomCaps?.termId === term.id
    ? { caps: roomCaps.caps, sheet: roomCaps.sheet, error: roomCaps.error, retry }
    : { caps: null, sheet: null, error: null, retry };
}

/** Run, head-or-selected version (with assignments/unplaced) and dataset for the current (term, run, version). */
export function useRunData() {
  const { term, runId, versionId } = useApp();
  const cache = useContext(RunCacheContext);
  if (!cache) throw new Error("useRunData() must be used inside <AppProvider>.");
  const { entries, load } = cache;
  const key = term && runId && versionId ? `${term.id}/${runId}/${versionId}` : null;
  const entry = key ? entries[key] : undefined;
  const stale =
    !entry?.data && term && runId
      ? Object.values(entries).find((e) => e.data?.run.id === runId)?.data
      : undefined;
  useEffect(() => {
    if (key) load(key);
  }, [key, load]);
  const stored = entry?.data?.dataset ?? stale?.dataset ?? null;
  const caps = useRoomCapsState();
  const seats = useMemo(() => runDataSeats(stored, caps.caps, caps.error, caps.sheet), [stored, caps.caps, caps.error, caps.sheet]);
  return {
    run: entry?.data?.run ?? stale?.run ?? null,
    version: entry?.data?.version ?? stale?.version ?? null,
    /** The run's dataset with each room's seats as every save on it reads them (runSeats). PR 4a.1 review (MAJOR 1):
     *  null until the Rooms page's seats are read (`seats.status`), so no page shows a room as within its seats from
     *  the run's own while they load or can't be read; RunGate waits or says why, Exports says "checking" / "unknown". */
    dataset: seats.dataset,
    /** The dataset as stored with the run: what a new version's cached copy is primed with (primeRunData), and what
     *  Exports' checks that need no room seat read while the seats are unknown. */
    storedDataset: seats.storedDataset,
    /** "" when no room is lowered; otherwise names the saved seats read, so a report cached for one version under other
     *  seats is computed again (report-cache.ts reportKey). */
    seatsKey: seats.seatsKey,
    /** PR 4a.1 review: whether the seats are read ("ready"), still being read ("loading") or unreadable ("failed", with
     *  `error`: the daily database limit, say); `retry` reads them again. */
    seats: { status: seats.status, error: caps.error, retry: caps.retry },
    loading: key !== null && !entry && !stale,
    error: entry?.error ?? null,
    refresh: () => {
      if (key) load(key, true);
    },
  };
}
