"use client";
// Dashboard · term overview (mockup 02). Workflow stepper derived from the term's runs and audit log, ledger figures
// from the head version, programs, the before-you-export checklist, static key dates, recent activity (audit log)
// and previous years (the other terms' head runs). Primary path: Upload → Build schedule (one click) → Results.
// Round 9 wave 2 (production label rule): no Draft stamp here ("Draft" is said once, on Export), the run and version
// numbers behind a Details toggle, times as "Oct 26, 4:44 PM ET" (when()), and audit actions in plain words.
import { ArrowRight, Play, Users } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { primedRunData, useApp, useRoomCapsState } from "@/components/AppProvider";
import { BuildStatus } from "@/components/BuildStatus";
import { AdvisorRequestsLine, ChangeRequestsCard } from "@/components/ChangeRequestsCard";
import { useClashingLetters } from "@/components/ClashingLettersDialog";
import { useTbaQuestion } from "@/components/TbaQuestionDialog";
import { useExemptRuleQuestion } from "@/components/ExemptRuleDialog";
import { NewTermDialog } from "@/components/NewTermForm";
import { PageHeader } from "@/components/PageHeader";
import { ProblemsDialog } from "@/components/ProblemTable";
import { RuledTable } from "@/components/RuledTable";
import { RunDetails } from "@/components/RunDetails";
import {
  Button,
  ButtonLink,
  Checklist,
  Chip,
  cx,
  LedgerFigure,
  LedgerFigures,
  Notice,
  Panel,
  StepRail,
  type ChecklistItem,
  type ChipTone,
} from "@/components/ui";
import { ADVISOR_AUDIT_HREF, advisorEditsLine, dayEt, mayBeAdvisorChange } from "@/lib/advisor-activity";
import { managesWorkspace } from "@/lib/advisor-publish";
import * as api from "@/lib/api";
import { BUILD_STAGE, buildAndSaveRun, BuildBackedOut, ROOM_RECOMMENDATIONS_HREF, RoomRecommendationsOpen, roomRecommendationsToast } from "@/lib/build-schedule";
import { masterSeedOf } from "@/lib/build-schedule-seed";
import { auditVerb } from "@/lib/event-words";
import { checkDataLine, eventText, fromMasterCount, overMaxCountWords, overMaxFigure, overMaxText, roomSeatsLine, sectionMaxWords, type OverMaxEvent, type RoomOverEvent } from "@/lib/over-max";
import { withSavedSeatsLowered } from "@/lib/rooms";
import { ackItemWords, acksFromEvents, allAcknowledged, groupProblems, ofKind, openCount, roomGroups, roomsAccepted, sectionMaxGroups, type ProblemKind } from "@/lib/problems";
import { seatsUnreadable } from "@/lib/seats-now";
import { keepNewer, watchDayChange } from "@/lib/run-events";
import { runEvents } from "@/lib/run-events-tab";
import { programsWithPlacements } from "@/lib/run-programs";
import { notInRunProgram, requestsPlacedLine, scheduleWord } from "@/lib/run-words";
import { checkedButUnsaved, markScheduleJustBuilt, useCheckedButUnsaved } from "@/lib/session";
import { OLD_MEASURE, OLD_MEASURE_TITLE, oldSpreadMeasure, SPREAD_OK } from "@/lib/spread";
import { belowTargetCount, changedTargetsLine, changedUnitTargets, hasUnitTargets, withUnitTargets } from "@/lib/units";
import { when } from "@/lib/time-text";
import { showToast } from "@/lib/toast";
import { clash } from "@/lib/final-check";
import { pickLabel } from "@/lib/choices";
import type { Assignment, AuditEvent, Dataset, FireOut, ScheduleRow, Section, Student, TermWithHead, VersionData } from "@/lib/types";
import s from "./page.module.css";

const NEXT: [string, string][] = [
  ["Upload this year's school files", "/upload"],
  ["Build the schedule", "/upload"],
  ["Review the schedule", "/results"],
  ["Export the files for advisors and the Student Services Suite", "/exports"],
];
const NEW_TERM = "new-term";
/** Recent activity shows this many events. */
const RECENT = 6;
/** Events the browser records (audit_client): the `after` cursor covers server events only. */
const n = (x: number) => x.toLocaleString();
const str = (v: unknown) => (typeof v === "string" ? v : "");
const local = (email: string) => email.split("@")[0];
// the clash test is final-check.ts clash: one rule for every page (a Friday overlap is permitted, 2026-11-05)

interface Loaded {
  now: number;
  head: VersionData | null;
  /** the run's dataset as stored (its own seats); the page reads it with the saved capacities (`ds` below) */
  dataset: Dataset | null;
  /** the dataset's Master seed (GET …/datasets/{id}), for "from Master-sheet placements"; null when none is stored */
  seed: readonly ScheduleRow[] | null;
  /** PR Q: only what the page shows (GET …/audit/scoped): the head and files runs' acknowledgements, exports and marks,
   *  and the newest RECENT of each log; never the whole log. Newest first. */
  events: AuditEvent[];
  /** "Advisor edits today": the day's counter (GET …/audit/scoped?today=1); null when it could not be read. */
  advisorEditsToday: number | null;
  /** The New York day (dayEt) that count was read for; once it is over the count is read again. */
  advisorEditsDay: string;
  /** The FINAL run's placements while a newer draft is the head (the program files come from it); null otherwise. */
  files: FilesRun | null;
}
type FilesRun = { students: Student[]; assignments: Assignment[] };

/** The placements of the run the program files come from when it is not the head run, with its dataset's students
 *  (the head's dataset when the two runs share one, so it is read once). */
async function filesRunPlacements(
  termId: string,
  runId: string,
  headDatasetId: string | null,
  headDataset: Promise<Dataset | null>,
): Promise<FilesRun> {
  const { run } = await api.getRun(termId, runId);
  const [version, dataset] = await Promise.all([
    api.getVersion(termId, runId, run.headVersionId),
    run.datasetId === headDatasetId ? headDataset : api.getDataset(termId, run.datasetId).then((d) => d.dataset),
  ]);
  return { students: dataset?.students ?? [], assignments: version.assignments };
}

export default function DashboardPage() {
  const { term, role } = useApp();
  const canStart = role === "admin" || role === "superadmin";
  if (!term) {
    return (
      <>
        <PageHeader title="Term overview">
          Where this term stands and what to do next. Nothing is on file yet.
        </PageHeader>
        <Panel title="Incoming students · start here" accent>
          <p className="small">
            Create a term for this year&apos;s incoming class, upload the school files, then press Build schedule.
          </p>
          {canStart ? (
            <StartTermButton variant="primary">
              Start a new term
              <ArrowRight size={16} aria-hidden />
            </StartTermButton>
          ) : (
            <Notice tone="info">Ask an admin to start a new term, then you can upload and run.</Notice>
          )}
        </Panel>
      </>
    );
  }
  // PR 4a.1: keyed by the term and its head run, so a new run (or another term) starts from nothing on screen ("—")
  // instead of the previous run's figures until its own arrive (the brief 58 / 50 seen in QA)
  return <Dashboard key={`${term.id}/${term.headRunId ?? ""}`} term={term} />;
}

const settled = <T,>(r: PromiseSettledResult<T>): T | null => (r.status === "fulfilled" ? r.value : null);

/** Round 8 (QA G01): the server refuses to build from a dataset that is no longer the term's latest (someone saved a
 *  newer upload since this page loaded). The Dashboard then refreshes and builds from the newest one, once. */
const staleDataset = (e: unknown): e is api.ApiError =>
  e instanceof api.ApiError && e.status === 409 && e.message.startsWith("A newer dataset was saved");

function Dashboard({ term }: { term: TermWithHead }) {
  const { terms, role, setRun, refreshTerms, mergeTerm, canEdit, currentRun, liveTick, workspaces, serverOffsetMs } = useApp();
  const router = useRouter();
  const canStart = role === "admin" || role === "superadmin";
  // round 10 (integration): the Advisors tab's queue holds only the workspaces an admin manages (owner or admin of), so
  // an admin who only edits in this term's workspace keeps the card here
  const decidesOnTab = managesWorkspace(role, workspaces, term.workspaceId);
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [building, setBuilding] = useState(false);
  // what the Build button is doing right now and since when (round 8, QA U07: more than "Building…")
  const [stage, setStage] = useState<string | null>(null);
  const [buildStartedAt, setBuildStartedAt] = useState<number | null>(null);
  // the problem table open (a figure or checklist row)
  const [open, setOpen] = useState<ProblemKind | null>(null);
  // locked letters that clash: the question before the engine runs (Build or Back; the Builder's decision 1, 2026-11-05)
  const { ask: askClashingLetters, dialog: clashingLettersDialog } = useClashingLetters();
  // 2026-11-20: the TBA question before a build, once per term (buildAndSaveRun onTbaQuestion)
  const { ask: askTba, dialog: tbaDialog } = useTbaQuestion();
  // 2026-11-20 (the owner, either-or exemptions): the exempt question per (program, cell) before a build
  const { ask: askExemptRule, dialog: exemptRuleDialog } = useExemptRuleQuestion();
  // round 10 (L2): the build's Stop, offered while the engine works (never while the run is saved)
  const stopRef = useRef<AbortController | null>(null);
  const [stoppable, setStoppable] = useState(false);
  // the head run as a live update left it (round 5 §4: its head, count and summary move without a terms reload)
  const run = currentRun && currentRun.id === term.headRun?.id ? currentRun : term.headRun;
  const headRunId = run?.id ?? null;
  const headVersionId = run?.headVersionId ?? null;
  const datasetId = run?.datasetId ?? term.latestDatasetId;
  // "Mark as sent" is recorded against the run the program files come from (the FINAL run while a newer draft is
  // open), the same run Export and the message panel use.
  const filesRunId = term.finalRunId ?? term.headRunId;
  const otherFilesRunId = filesRunId && filesRunId !== headRunId ? filesRunId : null;

  useEffect(() => {
    let live = true;
    const fullRead = datasetId ? api.getDataset(term.id, datasetId) : Promise.resolve(null);
    const datasetRead = fullRead.then((d) => d?.dataset ?? null);
    // PR Q: the runs whose claims the page reads (the head's acknowledgements and exports, the files run's marks), the
    // newest events for Recent activity and the count of today's advisor changes, never the whole log; the runs' part is held in the
    // tab for Results and Exports (run-events.ts)
    const runs = [...new Set([headRunId, filesRunId].filter((r): r is string => !!r))];
    // the New York day "Advisor edits today" is asked for (as the read begins: one that crosses midnight is read again),
    // by the server's clock: the server counts its own day, and this browser's clock may be ahead or behind
    const day = dayEt(Date.now() + serverOffsetMs);
    // Each piece on its own: one failed read (the dataset, say) must not blank every count on the page.
    Promise.allSettled([
      headRunId && headVersionId ? api.getVersion(term.id, headRunId, headVersionId) : Promise.resolve(null),
      datasetRead,
      api.scopedAudit(term.id, { runs, recent: RECENT, today: true }).then((r) => {
        // 2026-11-19 (review of #142): held only while this read is the page's own. An answer that lands after the
        // page moved on (another page, another head run) would replace what Results or Exports hold for their runs.
        if (live) runEvents.hold(term.id, runs, r);
        return r;
      }),
      otherFilesRunId ? filesRunPlacements(term.id, otherFilesRunId, datasetId, datasetRead) : Promise.resolve(null),
      fullRead,
    ]).then(([head, dataset, events, files, full]) => {
      if (!live) return;
      const meta = settled(full);
      setData((prev) => ({
        now: Date.now(),
        head: settled(head),
        dataset: settled(dataset),
        seed: masterSeedOf(meta)?.rows ?? null,
        // merged with the page's own events of these runs: an acknowledgement made while the read was on its way stays
        // (review of eb7414b)
        events: keepNewer(prev?.events ?? [], settled(events)?.events ?? [], runs),
        advisorEditsToday: settled(events)?.advisorEditsToday ?? null,
        advisorEditsDay: day,
        files: settled(files),
      }));
      const failed = [head, dataset, events, files].find((r): r is PromiseRejectedResult => r.status === "rejected");
      setError(failed ? `Part of the term could not be loaded (${failed.reason instanceof Error ? failed.reason.message : "request failed"}); counts that need it show —.` : null);
    });
    return () => {
      live = false;
    };
    // the head version is loaded by its own effect below; a live change must not reload the whole audit log
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term.id, headRunId, datasetId, otherFilesRunId]);

  // A live change (round 5 §4): the new head version (cached on the server: no read) and only the audit events recorded
  // since the newest one on screen (one page; never the whole log again), so recent activity updates without a refresh.
  useEffect(() => {
    if (!liveTick || !headRunId || !headVersionId) return;
    let live = true;
    void (async () => {
      // the live update already brought this version into the tab (primed): no request; else one cached read
      const primed = primedRunData(`${term.id}/${headRunId}/${headVersionId}`)?.version;
      const head = primed
        ? { version: primed, assignments: primed.assignments, unplaced: primed.unplaced }
        : await api.getVersion(term.id, headRunId, headVersionId).catch(() => null);
      // the newest event of any log (newest first); what is already on screen comes back too and is dropped by id
      const newest = data?.events[0];
      const delta = newest ? await api.listAudit(term.id, { since: newest.ts }).catch(() => null) : null;
      // PR #142 review (Bugbot): an advisor's change among the new events moves "Advisor edits today": read the day's
      // counter again (one document), never the advisors' events
      const known0 = new Set((data?.events ?? []).map((e) => e.id));
      const day = dayEt(Date.now() + serverOffsetMs);
      const today = delta?.events.some((e) => !known0.has(e.id) && mayBeAdvisorChange(e.action))
        ? await api.scopedAudit(term.id, { today: true }).then((r) => r.advisorEditsToday ?? null).catch(() => undefined)
        : undefined;
      if (!live) return;
      setData((d) => {
        if (!d) return d;
        const known = new Set(d.events.map((e) => e.id));
        return {
          ...d,
          now: Date.now(),
          head: head ?? d.head,
          events: delta ? [...delta.events.filter((e) => !known.has(e.id)), ...d.events] : d.events,
          advisorEditsToday: today === undefined ? d.advisorEditsToday : today,
          advisorEditsDay: today === undefined ? d.advisorEditsDay : day,
        };
      });
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveTick, headVersionId]);

  // 2026-11-19 (review of #142): "today" is the New York day the count was read for. A page left open past midnight
  // there reads the day's counter again (one document) when the window gets focus or the tab is shown, or within a
  // minute while it is shown (run-events.ts watchDayChange). A read that fails shows "—", never yesterday's count as
  // today's, and is tried again at the next check. The day is told by the server's clock (this browser's clock plus
  // serverOffsetMs): the server counts its own New York day, so a browser clock that is ahead would ask while the
  // server is still on the old day and file yesterday's count under the new day.
  const editsDay = data?.advisorEditsDay ?? null;
  useEffect(() => {
    if (!editsDay) return;
    let live = true;
    const stop = watchDayChange({
      day: editsDay,
      today: () => dayEt(Date.now() + serverOffsetMs),
      target: window,
      doc: document,
      read: (today) =>
        api.scopedAudit(term.id, { today: true }).then(
          (r) => {
            if (live) setData((d) => (d ? { ...d, advisorEditsToday: r.advisorEditsToday ?? null, advisorEditsDay: today } : d));
            return true;
          },
          () => {
            if (live) setData((d) => (d && d.advisorEditsToday !== null ? { ...d, advisorEditsToday: null } : d));
            return false;
          },
        ),
    });
    return () => {
      live = false;
      stop();
    };
  }, [term.id, editsDay, serverOffsetMs]);

  const sum = run?.summary;
  // review finding 5 (2026-11-10): each room's seats as the lower of the run's and the Rooms page's now, the number
  // every save on this run is held to (store.ts withSeatsNow), so a room lowered after the build shows here as past its
  // seats. PR 4a.1: the provider's capacities (read once per term, again when the term's seats counter moves or the
  // window gets focus: no fetch of the page's own, #141's extra reads gone), and no figure until they are read: "—"
  // while loading, and when they can't be read (PR Q: the daily database limit included) the page says why below,
  // never the run's own seats, which can be higher than the room's now
  const capsNow = useRoomCapsState();
  const stored = data?.dataset ?? null;
  const ds = useMemo(() => (stored && capsNow.caps ? withSavedSeatsLowered(stored, capsNow.caps, capsNow.sheet) : null), [stored, capsNow.caps, capsNow.sheet]);
  // PR 4a.1 review (minor 9): what needs no room seat (the students, the programs, each program's conflicts and requests
  // to place, unit targets) reads the run's dataset as stored, so only the figures that do wait: the two over-the-max
  // figures, the problem lists and the checks on rooms and section maxes. The line says exactly that.
  const base = stored;
  const capsError = capsNow.error
    ? `${seatsUnreadable(capsNow.error)}; the room and section-max figures show — and the problem lists wait for them.`
    : null;
  const head = data?.head ?? null;
  const events = data?.events ?? [];
  const headEvents = events.filter((e) => e.runId === term.headRunId);
  // round 9 (QA A1): advisors' direct edits, reverts and Ask changes today. PR Q (review of eb7414b): the server counts
  // them as they are recorded (advisor-activity.ts isAdvisorChange), one document per New York day, so the page reads
  // one number instead of the advisors' events
  const advisorEdits = data?.advisorEditsToday ?? null;

  // ---------- workflow ----------
  const done = [
    !!term.latestDatasetId,
    !!term.headRunId,
    !!run && (run.versionCounter > 1 || headEvents.some((e) => e.action === "acknowledge")),
    headEvents.some((e) => e.action === "export"),
  ];
  const step = done.findIndex((x) => !x) + 1 || 5; // 5 = every step done
  const freshIncoming = term.status === "open" && !term.latestDatasetId && !run;
  /** 2026-11-08: files on Upload in this tab but not saved: the one-click Build would use the older dataset. 2026-11-14
   *  (PR #132 review): read reactively (the hook on every render), so a check that lands after this page drew counts. */
  const unsavedHere = useCheckedButUnsaved(term.id, term.latestDatasetId);
  const unsavedCheck = term.status === "open" && unsavedHere;
  /** Dataset on file, no run yet, nothing checked and unsaved — one-click Build schedule from the dashboard. */
  const readyToBuild = term.status === "open" && !!term.latestDatasetId && !run && !unsavedCheck;
  const closedTerm = term.status === "final" || term.status === "archived";
  const [nextLabel, nextHref]: [string, string] = unsavedCheck
    ? ["Save the files on Upload", "/upload"]
    : freshIncoming
    ? ["Upload this year's school files", "/upload"]
    : readyToBuild
      ? ["Build the schedule", "/upload"]
      : step <= 4
        ? NEXT[step - 1]
        : closedTerm && canStart
          ? ["Start a new term", NEW_TERM]
          : closedTerm
            ? ["Open history", "/history"]
            : sum?.unplaced || sum?.hardConflicts
              ? ["Review placements", "/results"]
              : ["Export the files for advisors and the Student Services Suite", "/exports"];
  const [statusTone, statusText]: [ChipTone, string] =
    term.status !== "open"
      ? ["ok", term.status === "final" ? "Final" : "Archived"]
      : !run
        ? ["outline", "Not started"]
        : run.practice
          ? ["warn", "Practice"]
          : ["info", "In review"];

  /** One build from one dataset: the saved data and the head version are read ("Checking data…"), then the engine
   *  runs and the run is saved ("Building schedule…"). */
  async function buildFrom(t: TermWithHead, fromDatasetId: string, base: { runId: string; versionId: string } | null) {
    setStage("Checking data…");
    const [saved, head] = await Promise.all([
      api.getDataset(t.id, fromDatasetId),
      base ? api.getVersion(t.id, base.runId, base.versionId) : Promise.resolve(null),
    ]);
    setStage("Building schedule…");
    // 2026-11-06 (the Builder's live QA, Set B): a first build locks the Master sheet's letters stored with the dataset
    // (GET …/datasets/{id} masterSeed), like Upload's own Build schedule; the meta is in hand, so it is passed rather
    // than read again by buildAndSaveRun. A rebuild keeps the head's own locks and never re-seeds.
    return buildAndSaveRun({
      term: t,
      dataset: saved.dataset,
      datasetId: fromDatasetId,
      head,
      seed: head ? null : masterSeedOf(saved),
      onClashingLetters: askClashingLetters,
      onTbaQuestion: askTba,
      onExemptRules: askExemptRule,
      // review (2026-11-21): an answer the build saved reaches this tab's terms, so the Build page shows it
      onTermSaved: mergeTerm,
      signal: stopRef.current?.signal,
      onStage: (now) => setStoppable(now === BUILD_STAGE),
    });
  }

  async function buildScheduleNow() {
    // 2026-11-14 (PR #132 review): read again at the click; files on Upload not saved go there, never the older dataset
    if (!term.latestDatasetId || checkedButUnsaved(term.id, term.latestDatasetId)) {
      router.push("/upload");
      return;
    }
    setBuilding(true);
    setBuildStartedAt(Date.now());
    setError(null);
    stopRef.current = new AbortController();
    try {
      let built: Awaited<ReturnType<typeof buildFrom>>;
      try {
        built = await buildFrom(term, term.latestDatasetId, headRunId && headVersionId ? { runId: headRunId, versionId: headVersionId } : null);
      } catch (e) {
        if (!staleDataset(e)) throw e;
        // G01: someone saved a newer upload since this page loaded. Refresh the term, say so, and build from it once.
        await refreshTerms();
        const fresh = await api.getTerm(term.id);
        const latest = fresh.term.latestDatasetId;
        if (!latest || latest === term.latestDatasetId) throw e;
        // 2026-11-14 (PR #132 fourth review): read again for the newer dataset, as at the click (a colleague saved it
        // while this build ran): the files on Upload in this tab are not it, so they go there and no run is saved
        if (checkedButUnsaved(term.id, latest)) {
          showToast({ tone: "info", title: "Newer upload found", text: "A newer dataset was saved since this page loaded, and the files on Upload in this tab are not it. No run was saved: save or remove those files on Upload, then build." });
          setBuilding(false);
          setStage(null);
          setBuildStartedAt(null);
          router.push("/upload");
          return;
        }
        showToast({
          tone: "info",
          title: "Newer upload found",
          text: "A newer dataset was saved since this page loaded. Building from that one instead.",
        });
        const base = fresh.headRun ? { runId: fresh.headRun.id, versionId: fresh.headRun.headVersionId } : null;
        built = await buildFrom({ ...fresh.term, headRun: fresh.headRun }, latest, base);
      }
      setStage("Filing outputs…");
      setRun(built.run.id, built.version.id);
      markScheduleJustBuilt();
      await refreshTerms();
      router.push("/results");
    } catch (e) {
      // round 10 (L2): a Stop is no failure: buildAndSaveRun's toast says no run was saved; Back on the clashing-letters
      // question is the user's own choice (nothing built, nothing to say)
      if (api.stopped(e) || e instanceof BuildBackedOut) {
        // nothing to show
      } else if (e instanceof RoomRecommendationsOpen) {
        // EGM review (2026-11-11): room recommendations to accept first: nothing was built; the Build page lists them,
        // and its one click accepts them and builds
        showToast(roomRecommendationsToast(e));
        router.push(ROOM_RECOMMENDATIONS_HREF);
      } else setError(e instanceof Error ? e.message : "Couldn't build the schedule.");
      setBuilding(false);
      setStage(null);
      setBuildStartedAt(null);
    } finally {
      stopRef.current = null;
      setStoppable(false);
    }
  }

  // ---------- per program / per section, from the head version ----------
  const byProgram = new Map<string, number>();
  for (const st of base?.students ?? []) byProgram.set(st.program, (byProgram.get(st.program) ?? 0) + 1);
  const programOf = new Map(base?.students.map((st) => [st.andrewId, st.program]));
  const sections = new Map(base?.sections.map((x) => [`${x.course} ${x.section}`, x]));
  const unplacedBy = new Map<string, number>();
  for (const [id] of head?.unplaced ?? []) {
    const p = programOf.get(id) ?? "?";
    unplacedBy.set(p, (unplacedBy.get(p) ?? 0) + 1);
  }
  const week = new Map<string, Section[]>();
  for (const [id, , key] of head?.assignments ?? []) {
    const sec = sections.get(key);
    if (sec) week.set(id, [...(week.get(id) ?? []), sec]);
  }
  const conflictsBy = new Map<string, number>();
  for (const [id, list] of week) {
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++)
        if (clash(list[i], list[j])) {
          const p = programOf.get(id) ?? "?";
          conflictsBy.set(p, (conflictsBy.get(p) ?? 0) + 1);
        }
  }
  // One over-the-max rule with Results and Ask (round 8, QA A3): sections sharing a room and time count together, a
  // section with no max is never over. Null until the head version and the dataset are on screen; the stored summary
  // stands in until then. Round 9 (QA D1, D2): Results' figure (overMaxFigure): only an overage above 0 against a shared
  // max that looks right; a shared max under 5 is "check the data"; every section in overMaxText's words.
  const figure = head && ds ? overMaxFigure(ds.sections, head.assignments, ds.recordsMax) : null; // PR #131 review (Codex): the typed max, never the room-sized limit
  const over = figure?.over ?? null;
  // Every problem count opens a table grouped by pattern (the owner's direction, 2026-10-29); a pattern acknowledged
  // for this run ("Override, that's OK") leaves the count. Until the head version and dataset are on screen, the
  // stored summary stands in.
  const acks = acksFromEvents(events, headRunId);
  const problems = useMemo(
    () =>
      head && ds
        ? groupProblems({
            dataset: ds,
            assignments: head.assignments,
            unplaced: head.unplaced,
            warnings: run?.warnings,
            acks,
            locks: { masterLocked: run?.masterLocked, origins: head.version.lockOrigins },
            fireLimit: run?.fireLimit, // EGM review: the students the build's fire limit transferred, flagged
            placeTba: run?.settings?.placeTba !== false, // the run's TBA answer
          })
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- acks is derived from events each render
    [head, ds, run?.warnings, run?.masterLocked, run?.fireLimit, run?.settings?.placeTba, events, headRunId],
  );
  const problemsReady = !!(head && ds);
  const conflictsOpen = problemsReady ? openCount(problems, "conflict") : (sum?.hardConflicts ?? 0);
  const unplacedOpen = problemsReady ? openCount(problems, "unplaced") : (sum?.unplaced ?? 0);
  // 2026-11-09 (the owner's rule): two figures, never one under the other. "Over a room's seats" is a real problem:
  // more students in a room at one moment than it has seats, each event named with its room and the sections in it then
  // (in prod the one room event, HBH 1206, sat behind 51 section events, and the card named 90-707 A, a section, under
  // "1 room past its seats"). "Over the section max" is the planning target, informational, with how many the Master
  // sheet's own rows explain. An accepted section ("Override, that's OK") leaves the open count. A room never does
  // (2026-11-19, build plan 8.2: the overage stays visible): accepting a room sets `roomAccepted`, never
  // `acknowledged`, so the figure keeps counting it and its line says how many are accepted.
  const roomsOpenEvents = problemsReady && over ? over.filter((e): e is RoomOverEvent => e.kind === "room" && roomGroups(problems).some((g) => !g.acknowledged && g.title === e.key)) : null;
  const roomsOpen = roomsOpenEvents ? roomsOpenEvents.length : 0;
  // "accepted" is an accept on the problem table. A room accepted in the Mark final dialog is on the finalize entry
  // (History), which this page's audit read does not carry. Mark final asks only on a built draft, so only that run's
  // row says "accept it when you mark final".
  const roomsAcceptedN = problemsReady ? roomsAccepted(problems).length : 0;
  const roomsAskedAtFinal = run?.status !== "final" && run?.kind !== "baseline";
  // before the problem table is ready the figure waits ("—"), as the room figure does: the stored count includes the
  // rooms, so showing it here would read 52 and then drop to 51 (review finding)
  const sectionsOpen = problemsReady ? sectionMaxGroups(problems).filter((g) => !g.acknowledged).length : 0;
  // "from Master-sheet placements" only for a run that records Master locks (a reimport or a baseline has none, and its
  // saves never ask about them; review finding)
  const fromMaster = over && head && ds && run?.masterLocked ? fromMasterCount(over, ds.sections, head.assignments, data?.seed) : null;
  // patterns accepted on the problem table ("Override, that's OK"): the figure drops them, so its line says so too
  const overAccepted = problemsReady ? ofKind(problems, "over_max").filter((g) => g.acknowledged).length : 0;
  const sectionFigure = figure ? { over: figure.over.filter((e) => e.kind === "section"), checkData: figure.checkData } : null;
  const sectionsList = (events: readonly OverMaxEvent[], limit: number) =>
    events.length ? `: ${events.slice(0, limit).map((e) => `${e.key} (${eventText(e)})`).join(", ")}${events.length > limit ? ` and ${events.length - limit} more` : ""}` : "";
  const openList = (kind: ProblemKind) => <Button size="sm" variant="ghost" onClick={() => setOpen(kind)}>Open</Button>;
  /** The figure's number as a button that opens the list, when there is something to open. */
  const figureValue = (kind: ProblemKind, count: number, words: string) =>
    count && problemsReady ? (
      <button type="button" className={s.figureButton} onClick={() => setOpen(kind)} aria-label={`${n(count)} ${words}: open the list`}>
        {n(count)}
      </button>
    ) : (
      n(count)
    );
  const onAcknowledge = async (id: `${ProblemKind}:${string}`) => {
    if (!headRunId || !headVersionId) return;
    try {
      const { event } = await api.postAudit(term.id, { action: "acknowledge", runId: headRunId, versionId: headVersionId, item: id });
      runEvents.remember(term.id, event);
      setData((d) => d && { ...d, events: [event, ...d.events.filter((e) => e.id !== event.id)] });
    } catch (e) {
      showToast({ tone: "bad", title: "Couldn't record that", text: e instanceof Error ? e.message : "Something went wrong." });
    }
  };
  // round 9: Results' "Below unit target" (units.ts); shown only with a target. Round 9 (review): the targets the run
  // was built with, as on Results, its files and its Final check; with no run yet the term's say whether to show it
  const unitDs = base && !head ? withUnitTargets(base, term.unitTargets) : base;
  const unitFigure = unitDs && hasUnitTargets(unitDs) ? (head ? belowTargetCount(unitDs, head.assignments, run?.programs) : null) : undefined;
  const targetsChanged = head && base ? changedUnitTargets(base, term.unitTargets, run?.programs) : [];

  const inScope = (p: string) => !term.programsInScope.length || term.programsInScope.includes(p);
  const pilotOrder = (p: string) =>
    term.programsInScope.includes(p) ? term.programsInScope.indexOf(p) : inScope(p) ? 0 : 99;
  const programNames = [...new Set([...term.programs.map((p) => p.name), ...byProgram.keys()])].sort(
    (a, b) => pilotOrder(a) - pilotOrder(b) || (byProgram.get(b) ?? 0) - (byProgram.get(a) ?? 0) || a.localeCompare(b),
  );
  // "Not in this run" follows Export (B1.1): a program the files run placed nobody in gets no workbook. Null (no
  // label) until those placements are on screen.
  const filesPlaced = otherFilesRunId
    ? data?.files
      ? programsWithPlacements(data.files.students, data.files.assignments)
      : null
    : head && base
      ? programsWithPlacements(base.students, head.assignments)
      : null;
  const notInRun = (p: string) => !!filesPlaced && !filesPlaced.has(p);
  // round 9 wave 2 (QA D5): a program with no students (or none placed by the files run) gets no review status: its
  // Status says "Not in this run", as its workbook column does
  const outOfRun = (p: string) => notInRunProgram(base ? (byProgram.get(p) ?? 0) : null, filesPlaced ? filesPlaced.has(p) : null);
  const sent = new Map(
    events
      .filter((e) => e.runId === filesRunId && e.action === "mark_sent")
      .map((e) => [str(e.meta.program), e.ts] as const)
      .reverse(),
  );
  const students = base?.students.length ?? sum?.students ?? 0;
  const pilotStudents = [...byProgram].filter(([p]) => inScope(p)).reduce((acc, [, c]) => acc + c, 0);
  const requests = sum ? sum.assignments + sum.unplaced : 0;

  // ---------- before you export ----------
  const checks: ChecklistItem[] = [
    term.dataMode === "synthetic"
      ? {
          id: "data",
          status: "warn",
          title: "Demo data",
          detail: "This term holds demo records made by the app",
        }
      : term.dataMode === "test"
        ? { id: "data", status: "warn", title: "Test term", detail: "Not the real class: every file is marked TEST DATA" }
        : { id: "data", status: "ok", title: "Staff-only student records", detail: "Andrew IDs and names as uploaded" },
  ];
  if (!sum)
    checks.push({ id: "run", status: "pending", title: "No run yet", detail: "Build the schedule to see the checks" });
  else {
    checks.push(
      sum.hardConflicts
        ? allAcknowledged(problems, "conflict")
          ? {
              id: "conflicts",
              status: "warn",
              title: `${n(sum.hardConflicts)} time conflicts (acknowledged)`,
              detail: "Accepted for this run; they are listed on the export",
              action: openList("conflict"),
            }
          : {
              id: "conflicts",
              status: "bad",
              title: `${n(conflictsOpen)} time conflicts`,
              detail: "Open the list to fix each one or accept it",
              action: problemsReady ? openList("conflict") : undefined,
            }
        : {
            id: "conflicts",
            status: "ok",
            title: "0 time conflicts",
            detail: "Verified independently of the optimizer",
          },
      sum.unplaced
        ? acks.has("unplaced") || allAcknowledged(problems, "unplaced")
          ? {
              id: "unplaced",
              status: "warn",
              title: `${n(sum.unplaced)} need attention (acknowledged)`,
              detail: "Listed on the “Needs attention” export sheet",
              action: problemsReady ? openList("unplaced") : undefined,
            }
          : {
              id: "unplaced",
              status: "bad",
              title: `${n(unplacedOpen)} need attention`,
              detail: "Open the list to fix each one or accept it",
              action: problemsReady ? openList("unplaced") : undefined,
            }
        : { id: "unplaced", status: "ok", title: "Every request placed" },
      // EGM review (2026-11-11): the fire limit kept a room at its seats; the students it moved are named, and the ones
      // it left out are in the count above with the room named
      ...fireChecks(run?.fireLimit, problemsReady ? openCount(problems, "fire") : null, problemsReady ? openList("fire") : undefined),
      roomsOpen && roomsOpenEvents
        ? {
            id: "rooms",
            status: "warn",
            title: overMaxCountWords(roomsOpen, roomsOpenEvents),
            detail: `${roomSeatsLine(roomsOpenEvents, 2)}. ${roomsAcceptedN ? `${roomsAcceptedN} accepted. ` : ""}Move students to another section${roomsAskedAtFinal ? ", ask for a larger room, or accept it when you mark final" : " or ask for a larger room"}.`,
            action: openList("over_max"),
          }
        : { id: "rooms", status: "ok", title: problemsReady ? "No room over its seats" : "Rooms: checked once the schedule is on screen" },
      !problemsReady
        ? { id: "over", status: "ok", title: "Section max: checked once the schedule is on screen" }
        : sectionsOpen
          ? {
              id: "over",
              status: "info",
              title: sectionMaxWords(sectionsOpen, sectionsOpen === sectionFigure?.over.length ? fromMaster : null),
              detail: "The max is the program office's planning target; past it, students may sit up to the room's seats. Raise the max in the Student Services Suite if it should be higher.",
              action: openList("over_max"),
            }
          : { id: "over", status: "ok", title: "No section over its max" },
    );
    if (figure?.checkData.length)
      checks.push({
        id: "check-data",
        status: "warn",
        title: `${n(figure.checkData.length)} shared ${figure.checkData.length === 1 ? "max looks" : "maxes look"} wrong`,
        detail: `${figure.checkData.slice(0, 2).map((x) => `${x.key}: ${overMaxText(x)}`).join("; ")}. Check the sections file.`,
      });
    if (run?.practice)
      checks.push({
        id: "practice",
        status: "warn",
        title: "Practice run",
        detail: "No exemptions loaded, so it can't be marked final",
      });
  }

  const previous = terms.filter(
    (t) => t.headRun && (t.year < term.year || (t.year === term.year && t.createdAt < term.createdAt)),
  );

  return (
    <>
      <PageHeader title="Term overview">
        Where this term stands: what is uploaded, whether a schedule exists, what still needs attention, and the next
        step.
      </PageHeader>
      {error && <Notice tone="bad">{error}</Notice>}
      {capsError && !capsNow.caps && <Notice tone="bad">{capsError}</Notice>}
      {!data && !error && (
        <p className="muted" role="status">
          Loading the term…
        </p>
      )}

      <Panel
        title={
          <span className={s.titleRow}>
            {term.name} · {term.programsInScope.length ? term.programsInScope.join(" + ") : "all programs"}
            <Chip tone={statusTone}>{statusText}</Chip>
          </span>
        }
      >
        {freshIncoming && (
          <p className={cx("small", s.startHint)}>
            New incoming class: upload the four school files, then press Build schedule.
          </p>
        )}
        {readyToBuild && (
          <p className={cx("small", s.startHint)}>
            Data is checked and ready. Build the schedule with recommended defaults — no need to visit Build settings.
          </p>
        )}
        {closedTerm && canStart && (
          <p className={cx("small", s.startHint)}>
            This term is closed. Start a new term when the next incoming class is ready to schedule.
          </p>
        )}
        <div className={s.stepper}>
          <div className={s.rail}>
            {!closedTerm && <StepRail current={step} flush />}
          </div>
          <div className={s.ctaGroup}>
            {readyToBuild && canEdit ? (
              <Button variant="primary" icon={Play} onClick={() => void buildScheduleNow()} disabled={building}>
                {building ? "Building…" : "Build schedule"}
              </Button>
            ) : nextHref === NEW_TERM ? (
              <StartTermButton variant="primary">
                {nextLabel}
                <ArrowRight size={16} aria-hidden />
              </StartTermButton>
            ) : (
              <ButtonLink href={nextHref} variant="primary">
                {nextLabel}
                <ArrowRight size={16} aria-hidden />
              </ButtonLink>
            )}
            {readyToBuild && (
              <ButtonLink href="/run" variant="secondary">
                Build settings
              </ButtonLink>
            )}
            {canStart && nextHref !== NEW_TERM && (
              <StartTermButton variant="secondary">Start a new term</StartTermButton>
            )}
          </div>
        </div>
        {building && <BuildStatus stage={stage} startedAt={buildStartedAt} onStop={stoppable ? () => stopRef.current?.abort() : null} />}
        {run && (
          <RunDetails>
            Run #{run.number} · version {run.versionCounter}
            {run.label ? ` · ${run.label}` : ""} · built by {run.createdBy} · {when(run.createdAt)}
          </RunDetails>
        )}
      </Panel>

      <LedgerFigures label={run ? "This term at a glance" : "No schedule yet"}>
        <LedgerFigure
          label={
            <>
              <Users size={12} aria-hidden /> Incoming students
            </>
          }
          value={base || sum ? n(students) : "—"}
          sub={term.programsInScope.length ? `${n(pilotStudents)} in pilot programs` : `${n(byProgram.size)} programs`}
        />
        <LedgerFigure
          label="Course requests placed"
          value={sum ? n(sum.assignments) : "—"}
          sub={
            sum && requests ? `${requestsPlacedLine(sum.assignments, requests)} (${((sum.assignments / requests) * 100).toFixed(1)}%)` : "No run yet"
          }
          tone={sum ? (sum.unplaced ? undefined : "ok") : undefined}
        />
        <LedgerFigure
          label="Time conflicts"
          value={sum ? figureValue("conflict", conflictsOpen, "time conflicts") : "—"}
          sub={sum && sum.hardConflicts > conflictsOpen ? `Hard rule, re-checked after every edit · ${n(sum.hardConflicts - conflictsOpen)} accepted` : "Hard rule, re-checked after every edit"}
          tone={sum ? (conflictsOpen ? "bad" : "ok") : undefined}
        />
        <LedgerFigure
          label="Needs attention"
          value={sum ? figureValue("unplaced", unplacedOpen, "need attention") : "—"}
          sub={!sum ? "No run yet" : unplacedOpen ? "Course requests not placed yet" : sum.unplaced ? "Accepted for this run" : "All requests placed"}
          tone={sum ? (unplacedOpen ? "bad" : "ok") : undefined}
        />
        <LedgerFigure
          label="Over a room's seats"
          value={sum && problemsReady ? figureValue("over_max", roomsOpen, "rooms over their seats") : "—"}
          sub={!sum ? "No run yet" : roomsOpenEvents ? `${roomsAcceptedN ? `${roomsAcceptedN} accepted · ` : ""}${roomSeatsLine(roomsOpenEvents, 2)}` : "Checked once the schedule is on screen"}
          tone={sum && problemsReady ? (roomsOpen ? "warn" : "ok") : undefined}
        />
        <LedgerFigure
          label="Over the section max"
          value={sum && problemsReady ? figureValue("over_max", sectionsOpen, "sections over the max") : "—"}
          sub={
            !sum
              ? "No run yet"
              : !problemsReady
                ? "Checked once the schedule is on screen"
                : sectionFigure
                  ? `${overAccepted ? `${n(overAccepted)} accepted · ` : ""}${sectionMaxWords(sectionsOpen, sectionsOpen === sectionFigure.over.length ? fromMaster : null)}${sectionsList(sectionFigure.over, 2)}${checkDataLine(sectionFigure.checkData, 2)}`
                  : "No section is over its max."
          }
        />
        {unitFigure !== undefined && (
          <LedgerFigure
            label="Below unit target"
            value={unitFigure === null ? "—" : n(unitFigure)}
            sub={
              unitFigure === null
                ? "No run yet"
                : targetsChanged.length
                  ? changedTargetsLine(targetsChanged)
                  : "Students under their program's core-unit target"
            }
            tone={unitFigure === null ? undefined : unitFigure ? "warn" : "ok"}
          />
        )}
        {/* 2026-11-19 (review of #157): a head run saved under the old measure is marked and never coloured, as in
            Previous years below and on History: the title and the threshold are of the measure now */}
        <LedgerFigure
          label={<span title="largest gap between a course's sections, each measured from its target by section max">Max section spread</span>}
          value={sum ? n(sum.maxSectionSpread) : "—"}
          sub={
            oldSpreadMeasure(sum) ? (
              <span className="faint" title={OLD_MEASURE_TITLE}>
                {OLD_MEASURE}
              </span>
            ) : (
              "Seats off its share of the course, worst section"
            )
          }
          tone={sum && !oldSpreadMeasure(sum) ? (sum.maxSectionSpread > SPREAD_OK ? "warn" : "ok") : undefined}
        />
      </LedgerFigures>

      {/* round 9 (QA A1): advisors' own edits are not requests, so they get their own line, linked to History's audit
          log showing advisors only; the card below counts the requests still waiting */}
      <p className="small">
        <Link href={ADVISOR_AUDIT_HREF} className={s.link}>
          {advisorEdits === null ? `Advisor edits today: ${data ? "—" : "…"}` : advisorEditsLine(advisorEdits)} <ArrowRight size={14} aria-hidden />
        </Link>
      </p>
      {/* brief 4: full width (a table of requests); every staff role may approve or reject, the server checks again.
          Round 10 (A4): admins and above decide on the Advisors tab (every live term's queue), so here they get one line
          with this term's count; editors keep the card */}
      {decidesOnTab ? <AdvisorRequestsLine term={term} /> : <ChangeRequestsCard term={term} canDecide={canEdit} onApplied={refreshTerms} />}

      <div className={s.cols}>
        <div className="stack">
          {/* round 9 wave 2 (QA U4): one heading for the block, the table named the same */}
          <Panel title={`Programs this term · ${n(students)} students in ${n(programNames.length)} programs`} flush>
            <RuledTable
              caption="Programs this term"
              rows={programNames}
              rowKey={(p) => p}
              empty="No programs yet: upload the program requirements."
              columns={[
                { key: "program", header: "Program", render: (p) => <strong>{p}</strong> },
                { key: "students", header: "Students", num: true, render: (p) => (base ? n(byProgram.get(p) ?? 0) : "—") },
                {
                  key: "status",
                  header: "Status", // QA U1: no run number in the header
                  render: (p) =>
                    !run ? (
                      <Chip tone="outline">Not run</Chip>
                    ) : outOfRun(p) ? (
                      <span className="faint">Not in this run</span>
                    ) : (
                      <Chip tone={statusTone}>{statusText}</Chip>
                    ),
                },
                {
                  key: "conflicts",
                  header: "Conflicts",
                  num: true,
                  render: (p) =>
                    inScope(p) && head ? (
                      <span className={(conflictsBy.get(p) ?? 0) ? "tone-bad strong" : "tone-ok"}>
                        {n(conflictsBy.get(p) ?? 0)}
                      </span>
                    ) : null,
                },
                {
                  key: "unplaced",
                  header: "Needs attention",
                  num: true,
                  render: (p) =>
                    inScope(p) && head ? (
                      <span className={(unplacedBy.get(p) ?? 0) ? "tone-bad strong" : undefined}>
                        {n(unplacedBy.get(p) ?? 0)}
                      </span>
                    ) : null,
                },
                {
                  key: "workbook",
                  header: "Advisor workbook",
                  render: (p) =>
                    !run ? (
                      <span className="faint">No run yet</span>
                    ) : notInRun(p) ? (
                      <span className="faint">Not in this run</span>
                    ) : sent.has(p) ? (
                      <Chip tone="ok">Sent {when(sent.get(p))}</Chip>
                    ) : (
                      <span className="muted">Not sent</span>
                    ),
                },
              ]}
            />
          </Panel>

          <Panel
            title="Previous years"
            flush
            actions={
              <Link href="/history" className={s.link}>
                Open History <ArrowRight size={14} aria-hidden />
              </Link>
            }
          >
            <RuledTable
              caption="Previous years"
              rows={previous}
              rowKey={(t) => t.id}
              empty="No other terms on file yet."
              columns={[
                { key: "term", header: "Term", render: (t) => <strong className="nowrap">{t.name}</strong> },
                // QA U1: the term and Final or Draft, never the run kind and number
                { key: "schedule", header: "Schedule", render: (t) => <Chip tone={scheduleWord(t, t.headRun) === "Final" ? "ok" : "outline"}>{scheduleWord(t, t.headRun)}</Chip> },
                {
                  key: "students",
                  header: "Students",
                  num: true,
                  render: (t) => n(t.headRun?.summary.students ?? 0),
                },
                {
                  key: "conflicts",
                  header: "Conflicts",
                  num: true,
                  render: (t) => n(t.headRun?.summary.hardConflicts ?? 0),
                },
                {
                  key: "spread",
                  header: "Max spread",
                  num: true,
                  render: (t) => {
                    const v = t.headRun?.summary.maxSectionSpread ?? 0;
                    // 2026-11-19 (review of #140): a spread saved under the old measure is marked, and never coloured
                    // by the threshold of the measure now, so the column does not read as one figure
                    const old = oldSpreadMeasure(t.headRun?.summary);
                    return (
                      <>
                        <span className={!old && v > SPREAD_OK ? "tone-warn strong" : undefined}>{n(v)}</span>
                        {old && (
                          <>
                            {" "}
                            <span className="faint tiny" title={OLD_MEASURE_TITLE}>
                              {OLD_MEASURE}
                            </span>
                          </>
                        )}
                      </>
                    );
                  },
                },
              ]}
            />
          </Panel>
        </div>

        <div className="stack">
          <Panel title="Before you export">
            <Checklist items={checks} />
          </Panel>

          <Panel
            title="Recent activity"
            actions={
              <Link href="/history" className={s.link}>
                Audit log <ArrowRight size={14} aria-hidden />
              </Link>
            }
          >
            {!data ? (
              <p className="small muted" role="status">
                Loading…
              </p>
            ) : events.length === 0 ? (
              <p className={s.empty}>Nothing has happened in {term.name} yet.</p>
            ) : (
              <ol className={s.activity}>
                {events.slice(0, RECENT).map((e) => {
                  const { what, detail } = describe(e);
                  return (
                    <li key={e.id} className={s.event}>
                      <time dateTime={e.ts} className="mono small muted">
                        {when(e.ts)}
                      </time>
                      <div>
                        <p>
                          <strong>{local(e.actor)}</strong> {what}
                        </p>
                        {detail && <p className="small muted">{detail}</p>}
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </Panel>
        </div>
      </div>
      <ProblemsDialog
        open={!!open}
        kind={open ?? "conflict"}
        groups={open ? ofKind(problems, open) : []}
        onClose={() => setOpen(null)}
        onAcknowledge={onAcknowledge}
        onFix={(g) => router.push(g.fixHref)}
        readOnly={!canEdit || !headRunId || term.status !== "open"}
      />
      {clashingLettersDialog}
      {tbaDialog}
      {exemptRuleDialog}
    </>
  );
}

/** EGM review (2026-11-11): the fire limit's line under "Before you export": the room(s) kept at their seats, the students
 *  it moved to another section with space (kept locked there; flagged, open to accept) and the ones it left out (in the
 *  needs-attention count, with the room named). Nothing when the build took nobody out. */
function fireChecks(fire: readonly FireOut[] | undefined, open: number | null, action: ReactNode | undefined): ChecklistItem[] {
  if (!fire?.length) return [];
  const moved = fire.filter((f) => f.to).length;
  const left = fire.length - moved;
  const rooms = [...new Set(fire.map((f) => f.room))];
  return [
    {
      id: "fire",
      status: moved && open !== 0 ? "info" : "ok",
      title: `Fire limit: ${rooms.join(", ")} kept at ${rooms.length === 1 ? "its" : "their"} seats`,
      detail:
        `${n(moved)} student${moved === 1 ? "" : "s"} moved to another section with space and kept locked there` +
        (open === 0 && moved ? " (accepted)" : "") +
        (left ? `; ${n(left)} left unplaced, in Needs attention` : ""),
      action: moved ? action : undefined,
    },
  ];
}

function StartTermButton({
  variant,
  children,
}: {
  variant: "primary" | "secondary";
  children: ReactNode;
}) {
  const { setTermId } = useApp();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={variant} onClick={() => setOpen(true)}>
        {children}
      </Button>
      <NewTermDialog
        open={open}
        onClose={() => setOpen(false)}
        onCreated={(id) => {
          setTermId(id);
          router.push("/upload");
        }}
      />
    </>
  );
}

/** One audit event as "<verb> <object>" + a short detail. Andrew IDs, courses and sections in mono. Round 9 wave 2
 *  (QA U3, production label rule): plain words, no underscores and no run numbers ("built the schedule", "undid a
 *  change"); History's audit log keeps the numbers. */
function describe(e: AuditEvent): { what: ReactNode; detail?: ReactNode } {
  const m = e.meta;
  const mono = (x: ReactNode) => <span className="mono">{x}</span>;
  const sec = (key: string | null) => (key ? key.slice(key.indexOf(" ") + 1) : "—");
  const reason = e.reason ? `“${e.reason}”` : undefined;
  const words = (x: string) => x.replace(/_+/g, " ");
  switch (e.action) {
    case "move":
      return {
        what: (
          <>
            moved {mono(e.student)} {mono(`${e.course} ${sec(e.from)} → ${sec(e.to)}`)}
          </>
        ),
        detail: reason,
      };
    case "add":
    case "override":
      return {
        what: (
          <>
            {e.action === "override" ? "overrode exemption" : "added"} {mono(e.student)} {mono(`${e.course} ${sec(e.to)}`)}
          </>
        ),
        detail: reason,
      };
    case "swap":
      return {
        what: (
          <>
            swapped {mono(e.student)} onto {mono(`${e.course} ${sec(e.to)}`)}
          </>
        ),
        detail: reason,
      };
    case "drop":
      return {
        what: (
          <>
            dropped {mono(e.student)} from {mono(e.course)}
          </>
        ),
        detail: reason,
      };
    case "lock":
    case "unlock":
      return {
        what: (
          <>
            {e.action}ed {mono(e.student)} {mono(e.to ?? e.course)}
          </>
        ),
        detail: reason,
      };
    case "undo":
      return e.student && e.course
        ? {
            what: (
              <>
                undid {mono(e.student)} {mono(`${e.course} ${sec(e.from)} → ${sec(e.to)}`)}
              </>
            ),
            detail: reason,
          }
        : { what: <>undid the last change</> };
    case "restore":
      return m.scope === "run"
        ? { what: <>restored an earlier run as a new draft</>, detail: reason }
        : { what: <>restored an earlier version of the schedule</>, detail: reason };
    case "run_created": {
      const programs = Array.isArray(m.programs) && m.programs.length ? m.programs.join(", ") : "all programs";
      const imp = m.reimport as { filename?: string; applied?: number; rejected?: number } | null | undefined;
      if (m.kind === "reimport" || m.kind === "baseline")
        return {
          what: <>imported {mono(imp?.filename ?? "a sheet")} as the schedule</>,
          detail: imp
            ? `${n(imp.applied ?? 0)} changes applied as locks · ${n(imp.rejected ?? 0)} rejected`
            : undefined,
        };
      return {
        what: <>built the schedule ({programs})</>,
        detail: m.practice ? "Practice run (no exemptions)" : undefined,
      };
    }
    case "dataset_uploaded": {
      const files = Object.values((m.files ?? {}) as Record<string, string>);
      const names = Object.values((m.mappingNames ?? {}) as Record<string, string | null>).filter(Boolean);
      return {
        what: <>uploaded {mono(files.join(", ") || "files")}</>,
        detail: names.length
          ? `Column mapping “${names.join("”, “")}”`
          : m.created === false
            ? "Same data as an earlier upload"
            : undefined,
      };
    }
    case "mapping_saved":
      return { what: <>saved column mapping “{str(m.name)}”</>, detail: words(str(m.kind)) };
    case "choices_synced":
      // 2026-11-20 (the owner): an either-or course takes its first course by default; nothing waits for a pick.
      // Round 4: the count includes choices found on the Conflict Sheets only, which may take none, so the feed says
      // only that a pick is optional (Upload says what each takes)
      return { what: <>found {String(m.count ?? 0)} either-or courses (a pick is optional)</>, detail: "from Convert" };
    case "choice_set": {
      // 2026-11-21 (the owner): a pick saved under the retired "which default" question (no override mark) no longer
      // applies; the optional override's picks do
      const courses = Array.isArray(m.courses) ? (m.courses as string[]).join(" or ") : "";
      return m.override === true
        ? { what: <>picked {mono(pickLabel(str(m.pick)))} for {str(m.program)} (override)</>, detail: courses || undefined }
        : { what: <>picked {mono(pickLabel(str(m.pick)))} for {str(m.program)}</>, detail: `${courses ? `${courses} · ` : ""}old "which default" question, no longer applied` };
    }
    case "choice_undone":
      return m.retired === true
        ? { what: <>cleared the old {mono(pickLabel(str(m.pick)))} pick for {str(m.program)}</>, detail: "it no longer applied" }
        : { what: <>undid the {mono(pickLabel(str(m.pick)))} pick for {str(m.program)}</> };
    case "sheet_questions_synced":
      return { what: <>found {String(m.count ?? 0)} questions about the exemptions sheet</>, detail: "from Convert" };
    case "sheet_answer_set":
      return { what: <>answered a question about the exemptions sheet</>, detail: str(m.answer) };
    case "sheet_answer_undone":
      return { what: <>undid an answer about the exemptions sheet</> };
    case "export":
      return { what: <>exported {mono(str(m.file))}</> };
    case "copy_ids":
      return { what: <>copied the IDs of {mono(str(m.sectionKey))}</> };
    case "acknowledge":
      return { what: <>acknowledged {ackItemWords(str(m.item))}</> };
    case "mark_sent":
      return {
        what: (
          <>
            marked the <strong>{str(m.program)}</strong> advisor workbook as sent
          </>
        ),
      };
    case "run_finalized":
      return { what: <>marked the schedule as final</> };
    case "run_unfinalized":
      return { what: <>took the schedule back from final</> };
    case "run_labelled":
      return { what: <>renamed a run</>, detail: str(m.label) && `“${str(m.label)}”` };
    case "term_created":
      return { what: <>created the term</>, detail: str(m.dataMode) && `${str(m.dataMode)} data` };
    case "term_archived":
      return { what: <>archived the term</> };
    case "term_deleted":
      return { what: <>deleted the term</> };
    // advisors (brief 4)
    case "advisor_view":
      return str(m.file)
        ? { what: <>downloaded the {str(m.program)} workbook</>, detail: "Advisor view" }
        : { what: <>viewed {Array.isArray(m.programs) ? (m.programs as string[]).join(" + ") : "their"} schedules</>, detail: "Advisor view · one entry per hour" };
    case "advisor_asked":
      return { what: <>asked about their students</>, detail: `“${str(m.question)}”${m.refused ? " · outside their scope" : ""}` };
    case "change_requested":
      return {
        what: (
          <>
            asked to change {mono(e.student)} {mono(`${e.course} ${sec(e.from)} → ${e.to && str(m.toCourse) && str(m.toCourse) !== e.course ? e.to : sec(e.to)}`)}
          </>
        ),
        detail: reason,
      };
    case "change_withdrawn":
      return { what: <>withdrew a change request for {mono(e.student)}</> };
    case "change_approved":
    case "change_rejected":
      return {
        what: (
          <>
            {e.action === "change_approved" ? "approved" : "rejected"} {local(str(m.requester))}&apos;s request for {mono(e.student)}{" "}
            {mono(`${e.course} ${sec(e.from)} → ${sec(e.to)}`)}
          </>
        ),
        detail: reason,
      };
    default:
      // QA U3: "reverted an edit", "undid a change", "applied a change"; never "edit_reverted"
      return { what: <>{auditVerb(String(e.action))}</>, detail: reason };
  }
}
