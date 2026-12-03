"use client";
// 06 · Adjust students: student list, student card, week preview, move panel (every section checked by the engine),
// lock/unlock, undo, the run's version history with restore, and the student's audit history.
// The selected student lives in the URL hash (#aid, or #aid/<course>/<section key> to open the move panel); never in
// a query string. PR 4a.1: #fix-room/<room event> opens the suggested moves for a room past its seats (room-fix.ts),
// worked out again here on the version and seats on screen, and saved as one batch through every save gate.
import { Download, Lock, LockOpen, Search, Undo2 } from "lucide-react";
import { preferenceStatus, preferencesOf, reviewLine } from "@/lib/preferences";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { primeRunData, useApp } from "@/components/AppProvider";
import { AskUndoButton, undoneLine, useAskUndoBusy } from "@/components/AskUndoButton";
import { FinalRunActions } from "@/components/FinalRunActions";
import { PageHeader } from "@/components/PageHeader";
import { RuledTable } from "@/components/RuledTable";
import { RunDetails } from "@/components/RunDetails";
import { Timetable, type TimetableBlock } from "@/components/Timetable";
import { Button, ButtonLink, Chip, Notice, Panel, type ChipTone } from "@/components/ui";
import { describeStudentEvent } from "@/lib/audit-text";
import { exemptCourses } from "@/lib/final-check";
import { heldAlternative } from "@/lib/validator";
import { ApiError, CONFIRM_TITLE, createVersion, engine, getRun, listVersions, studentAudit, withConfirms, type ConfirmCode, type SaveConfirms } from "@/lib/api";
import { useConfirm } from "@/components/ConfirmDialog";
import { dropRequirementActions, dropRequirementPreview, noSectionAdvice, noSectionGroups } from "@/lib/no-section-drops";
import { noSectionSummary } from "@/lib/warning-collapse";
import { originalIdOf } from "@/lib/original-ids";
import { overMaxFigure, roomEventLine, type RoomOverEvent } from "@/lib/over-max";
import { reasonLine } from "@/lib/reason-now";
import { roomFix, roomFixActions, roomFixWords } from "@/lib/room-fix";
import { cellAttr, consumeJump, scrollToCell, watchJump } from "@/lib/glow";
import { ownWrite, undoneActorOf, useChangedCells } from "@/lib/live-text";
import { formatStudent, studentNameOf } from "@/lib/student-lookup";
import { lockedWords, versionLabel } from "@/lib/review-words";
import { reportKey } from "@/lib/report-cache";
import { memory } from "@/lib/session";
import { when } from "@/lib/time-text";
import { distinctTimes, meets } from "@/lib/timetable";
import type {
  AuditEvent,
  CreateVersionBody,
  PreviewMoveResult,
  ReportResult,
  Section,
  StudentRow,
  Version,
} from "@/lib/types";
import { clashes, localStudentRows, MINI_SHORT, MINI_TONE, programStats } from "../results/logic";
import {
  errorText,
  primeReport,
  ProgramBar,
  ReasonDialog,
  RunGate,
  RunStateStamp,
  useProgramFilter,
  useRunReport,
  type Loaded,
} from "../results/shared";
import { MovePanel } from "./MovePanel";
import styles from "./page.module.css";

/** Recorded by the browser (Exports); Review's student history needs only the server-recorded events. */

// ---------- the hash (#aid[/course/sectionKey]) ----------
const subscribeHash = (fn: () => void) => {
  window.addEventListener("hashchange", fn);
  return () => window.removeEventListener("hashchange", fn);
};
const readHash = () => decodeURIComponent(window.location.hash.slice(1));
/** replaceState keeps Next's router state; the synthetic event wakes useSyncExternalStore. */
function setHash(value: string) {
  window.history.replaceState(null, "", `#${encodeURIComponent(value).replaceAll("%2F", "/")}`);
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

/** PR 4a.1: Review's hash for a room's suggested moves (room-fix.ts roomFixHref). */
const FIX_ROOM = "fix-room/";

type Flag = "unplaced" | "long" | "locked" | "exempt";
// the count on each filter is students, not placements (QA U08): "Exempt 146" means 146 students carry an exemption
const FLAGS: { id: Flag; label: string; tone: ChipTone; hint: string }[] = [
  { id: "unplaced", label: "Unplaced", tone: "bad", hint: "Students with at least one course this run could not place" },
  { id: "long", label: "Long day", tone: "warn", hint: "Students with a day longer than the limit" },
  { id: "locked", label: "Locked", tone: "outline", hint: "Students with a locked placement" },
  { id: "exempt", label: "Exempt", tone: "info", hint: "Students with at least one exemption on file (they may still be placed elsewhere)" },
];

export default function ReviewPage() {
  const { term, canEdit, user } = useApp();
  const state = useRunReport();
  const [undoing, setUndoing] = useState(false);
  // QA D11 (round 9): while an Ask change's Undo asks or works, the header's Undo isn't shown behind its dialog;
  // whichever Undo started it (round 9 review): the Versions list here, or the plan card or "What Ask did" in the Ask
  // panel beside the page
  const askUndoing = useAskUndoBusy();
  const [problem, setProblem] = useState<{ text: string; stale: boolean } | null>(null);
  const { run, version } = state;
  const ctl = useMutations(state, setProblem);
  const canUndo = !!(ctl.editable && version?.undoTargetId);
  // Live updates (round 5) can move this page to someone else's newer version: then Undo says whose change it takes
  // back, so nobody undoes an advisor's change believing it is their own last one. The walk reads the run's cached
  // version list, which the list below fills: `listTick` re-renders this header when it does.
  const [, setListTick] = useState(0);
  const onList = useCallback(() => setListTick((n) => n + 1), []);
  const undoneActor =
    canUndo && version && term && run ? undoneActorOf(version, memory.reviewLists.get(`${term.id}/${run.id}`)?.versions ?? []) : null;
  const theirs = undoneActor && user?.email && undoneActor !== user.email.toLowerCase() ? undoneActor : null;

  const undo = async () => {
    if (!version) return;
    setUndoing(true);
    try {
      await ctl.commit({ kind: "undo", baseVersionId: version.id });
    } catch {
      /* shown by commit */
    } finally {
      setUndoing(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Students"
        flowStep={3}
        stamps={run && term && <RunStateStamp run={run} term={term} />}
        actions={
          <>
            {/* read only (round 5): no edit controls at all, not disabled ones */}
            {canEdit && !askUndoing && (
              <Button
                icon={Undo2}
                onClick={undo}
                disabled={!canUndo || undoing}
                title={
                  !canUndo
                    ? "Nothing to undo in this run"
                    : theirs
                      ? `Takes back ${theirs}'s change`
                      : "Restore the version before the last change"
                }
              >
                {undoing ? "Undoing…" : theirs ? `Undo ${theirs.split("@")[0]}'s change` : "Undo last change"}
              </Button>
            )}
            <ButtonLink href="/exports" variant="primary" icon={Download}>
              Go to export
            </ButtonLink>
          </>
        }
      >
        Find a student, see their week, and move, place or lock their sections. Every change is saved as a new
        version you can undo.
      </PageHeader>
      {problem && (
        <Notice
          tone="bad"
          title={problem.stale ? "This run changed" : "That change wasn't saved"}
          actions={
            problem.stale ? (
              <Button size="sm" variant="primary" onClick={() => void ctl.reload().then(() => setProblem(null))}>
                Reload
              </Button>
            ) : (
              <Button size="sm" onClick={() => setProblem(null)}>
                Dismiss
              </Button>
            )
          }
        >
          {problem.text}
        </Notice>
      )}
      <RunGate state={state}>{(d) => <Review {...d} ctl={ctl} onList={onList} />}</RunGate>
      {ctl.dialog}
    </>
  );
}

/** Version writes: every change is a new version on top of the one on screen (409 if someone else got there first). */
function useMutations(
  state: ReturnType<typeof useRunReport>,
  setProblem: (p: { text: string; stale: boolean } | null) => void,
) {
  const { term, setRun, refreshTerms } = useApp();
  const { run, version, storedDataset, seatsKey, refresh } = state;
  const editable = !!(term && run && version && term.status === "open" && version.id === run.headVersionId);
  const { confirm, dialog } = useConfirm();
  const commit = async (body: CreateVersionBody, report?: ReportResult) => {
    if (!term || !run) return;
    setProblem(null);
    try {
      // 2026-11-09: a save that moves, drops or unlocks a Master-sheet placement, or (from a panel that did not ask
      // already) pushes a section past its max, is confirmed from the server's own answer, by exactly the keys it
      // names. 2026-11-20: a room the save fills past its seats is asked the same way, in its own dialog (a hand
      // batch, Undo last change, Restore this version, or a move whose numbers changed since the panel showed them)
      const res = await withConfirms(
        (confirms) => createVersion(term.id, run.id, withConfirmed(body, confirms)),
        (code, message) => confirm({ title: CONFIRM_TITLE[code], body: message, confirmLabel: CONFIRM_LABEL[code], danger: true }),
      );
      if (!res) throw new Error(NOT_CONFIRMED);
      ownWrite(res.version.id); // a live refetch that beats this answer never announces it as someone else's
      // the move's report was read with the seats on screen (useRunData's dataset), so it is cached under them
      if (report) primeReport(reportKey(res.version.id, seatsKey), report);
      if (storedDataset) {
        primeRunData(`${term.id}/${run.id}/${res.version.id}`, {
          run: res.run,
          version: { ...res.version, assignments: res.assignments, unplaced: res.unplaced },
          dataset: storedDataset,
        });
      }
      setRun(run.id, res.version.id);
      void refreshTerms();
    } catch (e) {
      setProblem({ text: errorText(e), stale: e instanceof ApiError && e.status === 409 });
      throw e;
    }
  };
  const reload = async () => {
    if (!term || !run || !version) return;
    const { run: fresh } = await getRun(term.id, run.id);
    if (fresh.headVersionId === version.id) refresh();
    else setRun(run.id, fresh.headVersionId);
    void refreshTerms();
  };
  /** A version another control wrote on this run (round 8: the Ask undo button): the page moves to it like its own. */
  const landed = (versionId: string) => {
    if (!run) return;
    ownWrite(versionId);
    setRun(run.id, versionId);
    void refreshTerms();
  };
  return { editable, commit, reload, landed, dialog };
}

/** The confirm button of each question a save may be asked (the dialog's title is api.ts CONFIRM_TITLE). */
const CONFIRM_LABEL: Record<ConfirmCode, string> = { over_capacity: "Go over the max", over_room: "Save past the room's seats", master_lock: "Move it anyway" };

/** The body with the keys the person confirmed added to what it already confirms (MovePanel's own ticks: the section
 *  max and, apart from it, the room). Each field is merged with its own: a section key never lands in the room's. */
function withConfirmed(body: CreateVersionBody, c: SaveConfirms): CreateVersionBody {
  const has = body as { confirmOverCapacity?: string[]; confirmOverRoom?: string[]; confirmMasterLocks?: string[] };
  const merge = (a?: string[], b?: string[]) => (a?.length || b?.length ? [...new Set([...(a ?? []), ...(b ?? [])])] : undefined);
  const over = merge(has.confirmOverCapacity, c.confirmOverCapacity);
  const room = merge(has.confirmOverRoom, c.confirmOverRoom);
  const master = merge(has.confirmMasterLocks, c.confirmMasterLocks);
  return { ...body, ...(over ? { confirmOverCapacity: over } : {}), ...(room ? { confirmOverRoom: room } : {}), ...(master ? { confirmMasterLocks: master } : {}) } as CreateVersionBody;
}

/** A save the person declined at a question (a Master-sheet placement, the max, a room's seats): nothing was written. */
const NOT_CONFIRMED = "Not saved: you chose not to go ahead.";
type Ctl = ReturnType<typeof useMutations>;

function Review({
  term,
  run,
  version,
  dataset,
  report,
  ctl,
  onList,
}: Loaded & { ctl: Ctl; onList: () => void }) {
  const { canEdit } = useApp();
  // the newest version this page has reached, for an answer that lands later (a click's closure holds the one from the
  // click, and while a new head loads the page may briefly show an older cached version): own answers advance it too
  const onScreen = useRef({ runId: run.id, id: version.id, number: version.number });
  useEffect(() => {
    const cur = onScreen.current;
    if (cur.runId !== run.id || version.number > cur.number) onScreen.current = { runId: run.id, id: version.id, number: version.number };
  });
  const hash = useSyncExternalStore(subscribeHash, readHash, () => "");
  const [hAid, hCourse, hTo] = hash.split("/");
  // PR 4a.1: the room the problem table's "Move N students to another section with space" opened (its event label)
  const fixRoom = hash.startsWith(FIX_ROOM) ? hash.slice(FIX_ROOM.length) : null;
  const roomPlan = useMemo(() => {
    if (!fixRoom) return null;
    const event = overMaxFigure(dataset.sections, version.assignments, dataset.recordsMax).over.find((e): e is RoomOverEvent => e.kind === "room" && e.key === fixRoom) ?? null;
    return { event, fix: event ? roomFix(dataset, version.assignments, event, { masterLocked: run.masterLocked, origins: version.lockOrigins }) : null };
  }, [fixRoom, dataset, version.assignments, run.masterLocked, version.lockOrigins]);
  const [applyingRoom, setApplyingRoom] = useState(false);

  // ---- lists: loaded whole once per run, then after each new head version only what is new, so an edit costs a few
  // reads, not the whole term's history again. A failed load says so: it is not an empty history.
  // Versions: a new head the page already holds (its own write, or a live update, primed it) is appended without a
  // read; otherwise only the versions after the newest number seen are fetched.
  const runKey = `${term.id}/${run.id}`;
  const [versions, setVersions] = useState<Version[] | null>(() => memory.reviewLists.get(runKey)?.versions ?? null);
  // PR Q: the selected student's events, with whose they are (another student's never show while theirs load)
  const [audit, setAudit] = useState<{ student: string; events: AuditEvent[] } | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [dropCourse, setDropCourse] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    (async () => {
      const last = memory.reviewLists.get(runKey);
      const known = last?.versions ?? null;
      const newest = known?.at(-1);
      let list: Version[];
      if (known && newest?.id === run.headVersionId) list = known;
      else if (known && version.id === run.headVersionId && version.number === (newest?.number ?? 0) + 1) list = [...known, version];
      else {
        const v = await listVersions(term.id, run.id, newest?.number);
        list = known ? [...known, ...v.versions] : v.versions;
      }
      if (!live) return;
      const cur = memory.reviewLists.get(runKey);
      memory.reviewLists.set(runKey, { audit: cur?.audit ?? new Map(), versions: list });
      setVersions(list);
      onList();
    })().catch((e) => live && setListError(errorText(e)));
    return () => {
      live = false;
    };
  }, [term.id, run.id, runKey, run.headVersionId, version, onList]);

  // ---- lookups ----
  const sectionOf = useMemo(() => new Map(dataset.sections.map((s) => [`${s.course} ${s.section}`, s])), [dataset]);
  const titleOf = useMemo(() => new Map(dataset.sections.map((s) => [s.course, s.title])), [dataset]);
  const lockedIds = useMemo(() => new Set(version.assignments.filter((a) => a[3]).map((a) => a[0])), [version]);
  // QA D9 (round 9): how many rows are locked, for the Locked filter's words (with run.seededFromMaster's count)
  const lockedRows = useMemo(() => version.assignments.filter((a) => a[3]).length, [version]);
  // 2026-11-09: a student's exempt courses are the save gate's (final-check.exemptCourses: the uploaded exemptions and
  // the Master sheet's EXEMPT marks), read from the dataset here, so the student report's "exemptions" column (the
  // uploaded list, which its freed units and the exported Students sheet read) stays as it was (review finding)
  const exemptOf = (andrewId: string): string[] => [...exemptCourses(dataset, andrewId)].sort();
  const flagsOf = (r: StudentRow): Flag[] =>
    [
      r.unplacedCourses && ("unplaced" as const),
      r.longDays > 0 && ("long" as const),
      lockedIds.has(r.andrewId) && ("locked" as const),
      exemptOf(r.andrewId).length > 0 && ("exempt" as const),
    ].filter((f): f is Flag => !!f);

  // ---- list filters ----
  const stats = programStats(dataset, version.assignments, version.unplaced);
  const { program } = useProgramFilter(stats);
  const [query, setQuery] = useState("");
  const [flags, setFlags] = useState<Set<Flag>>(new Set());
  function onQuery(v: string) {
    setQuery(v);
  }
  const toggle = <T,>(set: Set<T>, v: T) => {
    const next = new Set(set);
    if (!next.delete(v)) next.add(v);
    return next;
  };
  const all = report?.studentReport ?? localStudentRows(dataset, version.assignments, version.unplaced, run.settings.maxDaySpanMinutes);
  const counts = Object.fromEntries(FLAGS.map((f) => [f.id, all.filter((r) => flagsOf(r).includes(f.id)).length]));
  const lockedLine = lockedWords(counts.locked, lockedRows, run.seededFromMaster?.kept ?? 0);
  const rows = all
    .filter(
      (r) =>
        (!program || r.program === program) &&
        (r.andrewId.toLowerCase().includes(query.trim().toLowerCase()) ||
          (r.name ?? "").toLowerCase().includes(query.trim().toLowerCase()) ||
          (!!originalIdOf(term.id, r.andrewId)?.toLowerCase().includes(query.trim().toLowerCase()))) &&
        (!flags.size || flagsOf(r).some((f) => flags.has(f))),
    )
    .sort((a, b) => Number(!a.unplacedCourses) - Number(!b.unplacedCourses) || a.andrewId.localeCompare(b.andrewId));

  const student = all.find((r) => r.andrewId === hAid) ?? rows[0] ?? null;
  const aid = student?.andrewId ?? null;
  const exempt = new Set(aid ? exemptOf(aid) : []);
  // a live change (round 5): the changed student's row and course are marked and glow when on screen (round 6.1)
  const { isChanged } = useChangedCells();
  // the live toast's jump (round 6.1): select that student and scroll the course row to the middle of the screen
  useEffect(
    () =>
      watchJump((j) => {
        setHash(j.student);
        return scrollToCell(j.cell, { find: (sel) => document.querySelector(sel), done: (found) => found && consumeJump(j.seq) });
      }, "/review"),
    [],
  );

  // Audit: only the selected student's history reads it. PR Q (review of eb7414b): that student's events only (POST
  // …/audit/scoped, one equality per log), never the whole log; held per student in the tab, and read again only when a
  // version the held answer hasn't caught up with touched this student, or no one in particular (an undo, a restore, a
  // build, a batch), so someone else's change to another student costs no read here. Reading the student again costs
  // about what a since-query would (two queries and their few events) and never grows with the rest of the term.
  useEffect(() => {
    if (!versions || !aid) return;
    let live = true;
    const lists = memory.reviewLists.get(runKey);
    const held = lists?.audit.get(aid);
    const head = versions.at(-1)?.number ?? 0;
    const unseen = versions.filter((v) => v.number > (held?.at ?? -1));
    if (held && !unseen.some((v) => !v.change?.student || v.change.student === aid)) return; // shown from the memory
    studentAudit(term.id, aid)
      .then((r) => {
        // a version is never written without its event, so what the answer holds is current as of `head`
        const cur = memory.reviewLists.get(runKey);
        // PR #142 review (Bugbot): an answer older than the one held (a slower read that started at an earlier head)
        // never overwrites it, here or on the page: the panel reads the held answer first
        const prev = cur?.audit.get(aid);
        if (prev && prev.at > head) return;
        const audit = new Map(cur?.audit ?? []).set(aid, { events: r.events, at: head });
        memory.reviewLists.set(runKey, { versions: cur?.versions ?? versions, audit });
        if (live) setAudit({ student: aid, events: r.events });
      })
      .catch((e) => live && setListError(errorText(e)));
    return () => {
      live = false;
    };
  }, [term.id, runKey, versions, aid]);
  const moveCourse = aid && hAid === aid ? hCourse : undefined;

  // ---- move preview (engine) for the open course ----
  // review finding 5 (2026-11-10): `dataset` is useRunData's, each room's seats as the save reads them (store.ts
  // withSeatsNow: the lower of the run's and the Rooms page's now), so a room lowered after the build shows "Room full"
  // in the engine's move preview and move too. None saved, or unreadable: the run's own (the save still holds the room
  // to the saved number).
  const previewKey = aid && moveCourse ? `${version.id}/${aid}/${moveCourse}` : null;
  const [preview, setPreview] = useState<{ key: string; result?: PreviewMoveResult; error?: string } | null>(null);
  useEffect(() => {
    if (!previewKey || !aid || !moveCourse) return;
    let live = true;
    engine("preview_move", {
      dataset,
      assignments: version.assignments,
      unplaced: version.unplaced,
      settings: run.settings,
      andrewId: aid,
      course: moveCourse,
    }).then(
      (result) => live && setPreview({ key: previewKey, result }),
      (e) => live && setPreview({ key: previewKey, error: errorText(e) }),
    );
    return () => {
      live = false;
    };
  }, [previewKey, aid, moveCourse, dataset, version, run.settings]);
  const pv = preview?.key === previewKey ? preview : null;
  const [picked, setPicked] = useState<{ key: string; to: string } | null>(null);
  const pick =
    picked?.key === previewKey
      ? picked.to
      : (pv?.result?.candidates.find((c) => c.sectionKey === hTo && !c.isCurrent)?.sectionKey ??
        pv?.result?.best ??
        null);

  // ---- the selected student ----
  const mine = aid ? version.assignments.filter((a) => a[0] === aid) : [];
  const myUnplaced = aid ? version.unplaced.filter((u) => u[0] === aid) : [];
  const mySections = mine.map((a) => sectionOf.get(a[2])).filter((s): s is Section => !!s);
  const current = mine.find((a) => a[1] === moveCourse)?.[2] ?? null;
  const proposed = pick && pick !== current ? pick : null;
  const blocks: TimetableBlock[] = [...mySections, ...(proposed ? [sectionOf.get(proposed)!] : [])].flatMap((s, i) => {
    const key = `${s.course} ${s.section}`;
    const variant =
      key === proposed && i >= mySections.length ? "ghost" : proposed && key === current ? "struck" : "normal";
    return distinctTimes(s.meetings).flatMap((m, j) =>
      [...(typeof m.days === "string" ? m.days : "")].map((d) => ({
        id: `${variant}-${key}-${j}-${d}`,
        day: d,
        start: m.start,
        end: m.end,
        label: key,
        sub: MINI_SHORT[s.mini],
        mini: s.mini,
        variant,
        // a live change to this course glows here too (round 6.1); the jump scrolls to the course row above
        changed: !!aid && isChanged(aid, s.course),
        cell: aid && variant !== "ghost" ? cellAttr(aid, s.course) : undefined,
      })),
    );
  });

  // ---- lock / unlock / restore prompts ----
  const [lockTarget, setLockTarget] = useState<{ course: string; key: string; locked: boolean } | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<Version | null>(null);
  // round 8: an Ask change undone later from the Versions panel: which applies are already undone, and what the last
  // undo did (how many rows came back, which were left and why)
  const undoneAsk = useMemo(() => new Set((versions ?? []).map((v) => v.revertOf).filter((id): id is string => !!id)), [versions]);
  const [askUndone, setAskUndone] = useState<{ text: string; left: { student: string; course: string; reason: string }[] } | null>(null);

  const order = dataset.programs.find((p) => p.name === student?.program)?.coreCourses ?? [];
  const rank = (c: string) => (order.includes(c) ? order.indexOf(c) : 99);
  const courseRows = [
    ...mine.map((a) => ({ course: a[1], key: a[2] as string | null, locked: a[3], reason: "" })),
    // PR 4a.1 (GAP 3): the stored reason is the row's id; the line shown is worked out again on the seats on screen
    ...myUnplaced.map((u) => ({ course: u[1], key: null, locked: false, reason: reasonLine(dataset, version.assignments, u, run.number, undefined, run.settings?.placeTba !== false) })),
  ].sort((a, b) => rank(a.course) - rank(b.course) || a.course.localeCompare(b.course));
  const conflicts = clashes(mySections).length;
  const target = student?.coreUnitTarget ?? null;
  const unitsOk = !student || target === null || student.scheduledUnits + student.freedUnitsFromExemptions >= target;
  // the tab's held answer for this student (shown at once on a return to them), else this page's latest read of them
  const heldEvents = aid ? (memory.reviewLists.get(runKey)?.audit.get(aid)?.events ?? (audit?.student === aid ? audit.events : null)) : null;
  const history = heldEvents ? heldEvents.filter((e) => e.student === aid) : null;
  // round 9: the courses with no sections this term, as one warning with a details list (not one warning each)
  const noSections = noSectionGroups(version.unplaced);

  return (
    <>
      {listError && (
        <Notice
          tone="bad"
          title="Couldn't load the version list or audit log"
          actions={
            <Button size="sm" onClick={() => window.location.reload()}>
              Try again
            </Button>
          }
        >
          {listError}
        </Notice>
      )}
      {run.status === "final" ? (
        <FinalRunActions run={run} />
      ) : (
        term.status !== "open" && (
          <Notice tone="info">
            {term.name} is {term.status}; its schedule can be read and exported but not changed.
          </Notice>
        )
      )}

      {roomPlan && (
        <Notice
          tone={roomPlan.event ? "warn" : "ok"}
          title={roomPlan.event ? `Suggested moves: ${roomEventLine(roomPlan.event)}` : "This room is within its seats now"}
          actions={
            <Button size="sm" variant="ghost" onClick={() => setHash("")}>
              Close
            </Button>
          }
        >
          {!roomPlan.event ? (
            <p className="small">{fixRoom} holds no more students than its seats on this version. Nothing to move.</p>
          ) : roomPlan.fix?.kind !== "move" ? (
            <p className="small">{roomPlan.fix ? roomFixWords(roomPlan.fix) : ""}.</p>
          ) : (
            <div className="stack-sm">
              <p className="small">
                These moves take students to sections of the same course whose rooms have space at that time; locked placements are never moved. Each one is checked again when saved
                (the room, a Monday-to-Thursday clash, the locks)
                {roomPlan.fix.short ? `; ${roomPlan.fix.short} more need a larger room (Rooms page)` : ""}.
              </p>
              <ul className="small">
                {roomPlan.fix.moves.map((m) => (
                  <li key={`${m.andrewId}/${m.course}`}>
                    <span className="mono">{formatStudent(m.andrewId, studentNameOf(dataset.students, m.andrewId))}</span>: <span className="mono">{m.from}</span> →{" "}
                    <span className="mono">{m.to}</span>
                  </li>
                ))}
              </ul>
              {canEdit && (
                <span className="cluster">
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={!ctl.editable || applyingRoom}
                    onClick={() => {
                      const fix = roomPlan.fix;
                      if (fix?.kind !== "move" || !roomPlan.event) return;
                      setApplyingRoom(true);
                      void ctl
                        .commit({
                          kind: "batch",
                          baseVersionId: version.id,
                          reason: `move ${fix.moves.length} student${fix.moves.length === 1 ? "" : "s"} out of ${roomPlan.event.room} (past its seats)`,
                          actions: roomFixActions(fix.moves),
                        })
                        .then(() => setHash(""), () => undefined)
                        .finally(() => setApplyingRoom(false));
                    }}
                  >
                    {roomFixWords(roomPlan.fix)}
                  </Button>
                </span>
              )}
            </div>
          )}
        </Notice>
      )}
      <ProgramBar dataset={dataset} assignments={version.assignments} unplaced={version.unplaced} />
      {noSections.length > 0 && (
        <Notice tone="warn" title={noSectionSummary(noSections)}>
          <details className="no-section-details" open={noSections.length === 1}>
            <summary className="small">{noSections.length === 1 ? "What to do" : `Show the ${noSections.length} courses`}</summary>
            <ul className="no-section-list">
              {noSections.map((g) => (
                <li key={g.course} className="stack-sm">
                  <p className="small">
                    <strong className="mono">{g.course}</strong> · {g.students.length} {g.students.length === 1 ? "student" : "students"}
                  </p>
                  <p className="small">{noSectionAdvice(g.course, g.students.length)}</p>
                  {!canEdit ? null : dropCourse === g.course ? (
                    <div className="stack-sm" style={{ marginTop: 8 }}>
                      {(() => {
                        const rows = dropRequirementPreview(g.students, dataset.students);
                        const programs = [...new Set(rows.map((r) => r.program).filter(Boolean))];
                        return (
                          <>
                            <p className="small">
                              Students and programs affected
                              {programs.length ? ` · ${programs.join(", ")}` : ""}:
                            </p>
                            <ul className="small" style={{ margin: 0, paddingLeft: 18, maxHeight: 160, overflow: "auto" }}>
                              {rows.slice(0, 40).map((r) => (
                                <li key={r.andrewId}>
                                  <span className="mono">{formatStudent(r.andrewId, r.name)}</span>
                                  {r.program ? ` · ${r.program}` : ""}
                                </li>
                              ))}
                              {rows.length > 40 && <li>…and {rows.length - 40} more</li>}
                            </ul>
                          </>
                        );
                      })()}
                      <span className="cluster">
                        <Button size="sm" variant="ghost" onClick={() => setDropCourse(null)}>
                          Cancel
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={!ctl.editable}
                          onClick={() =>
                            void ctl
                              .commit({
                                kind: "batch",
                                baseVersionId: version.id,
                                reason: `drop ${g.course} requirement (no sections this term)`,
                                actions: dropRequirementActions(g.course, g.students),
                                confirmRequirementDrops: true,
                              })
                              .then(() => setDropCourse(null))
                          }
                        >
                          Apply drop for {g.students.length}
                        </Button>
                      </span>
                    </div>
                  ) : (
                    <Button size="sm" variant="secondary" disabled={!ctl.editable} onClick={() => setDropCourse(g.course)}>
                      Drop this requirement for all {g.students.length}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </details>
        </Notice>
      )}
      <div className={styles.layout}>
        {/* ---------------- left: list, student history, versions ---------------- */}
        <div className="stack">
          <Panel flush className={styles.listPanel}>
            <div className={styles.listHead}>
              <label className={styles.search}>
                <Search size={15} aria-hidden />
                <input
                  type="search"
                  className="input"
                  placeholder="Search ID or name…"
                  aria-label="Search Andrew ID or name"
                  value={query}
                  onChange={(e) => onQuery(e.target.value)}
                />
              </label>
              <div className={styles.filters} role="group" aria-label="Filter students">
                {FLAGS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    className={styles.filter}
                    aria-pressed={flags.has(f.id)}
                    title={f.id === "locked" ? lockedLine : f.hint}
                    onClick={() => setFlags(toggle(flags, f.id))}
                  >
                    {f.label} <span className="mono">{counts[f.id]}</span>
                  </button>
                ))}
              </div>
              {/* QA D9 (round 9): "Locked 333" says what is locked and where the locks came from, on screen while it filters */}
              {flags.has("locked") && <p className="tiny muted">{lockedLine}</p>}
            </div>
            <RuledTable
              caption="Students"
              tight
              // QA U10 (round 9): the list uses the page's height, not a small fixed box
              maxHeight="max(360px, calc(100vh - 230px))"
              rows={rows}
              rowKey={(r) => r.andrewId}
              selectedKey={aid}
              onSelect={(r) => setHash(r.andrewId)}
              rowClassName={(r) => (isChanged(r.andrewId) ? "live-changed" : undefined)}
              empty="No students match."
              columns={[
                {
                  key: "id",
                  header: "Student",
                  mono: true,
                  className: styles.studentCol,
                  render: (r) => (
                    <span className="cluster" data-changed-row={r.andrewId}>
                      <strong>{formatStudent(r.andrewId, r.name)}</strong>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={(e) => {
                          e.stopPropagation();
                          const first = version.unplaced.find((u) => u[0] === r.andrewId)?.[1]
                            ?? version.assignments.find((a) => a[0] === r.andrewId)?.[1];
                          setHash(first ? `${r.andrewId}/${first}` : r.andrewId);
                        }}
                        aria-label={`Adjust ${r.andrewId}`}
                      >
                        Adjust
                      </Button>
                    </span>
                  ),
                },
                { key: "program", header: "Prog" },
                {
                  key: "units",
                  header: "Units",
                  mono: true,
                  render: (r) => (r.coreUnitTarget != null ? `${r.scheduledUnits}/${r.coreUnitTarget}` : `${r.scheduledUnits}`),
                },
                {
                  key: "flag",
                  header: "Flag",
                  className: styles.flagCol,
                  render: (r) => {
                    const f = FLAGS.find((x) => x.id === flagsOf(r)[0]);
                    return f && <Chip tone={f.tone}>{f.label}</Chip>;
                  },
                },
              ]}
            />
            <p className={`small muted ${styles.listFoot}`} role="status">
              Showing {rows.length} of {all.length} students · filter counts are students, not placements
            </p>
          </Panel>

          {aid && (
            <Panel
              title={
                <>
                  History for <span className="mono">{aid}</span>
                </>
              }
            >
              {history === null ? (
                <p className="small muted">{listError ? "Not available." : "Loading…"}</p>
              ) : history.length ? (
                <ul className={styles.events}>
                  {history.map((e) => (
                    <li key={e.id}>
                      <span className="small muted">{when(e.ts)}</span>
                      <div>
                        <p className="strong">{describe(e)}</p>
                        {e.reason && <p className="small">“{e.reason}”</p>}
                        <p className="tiny muted">{e.actor}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="small muted">No manual changes for this student yet.</p>
              )}
            </Panel>
          )}

          <Panel title="Versions">
            {askUndone && (
              <Notice tone="ok" title={askUndone.text} actions={<Button size="sm" onClick={() => setAskUndone(null)}>Dismiss</Button>}>
                {askUndone.left.length > 0 && (
                  <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                    {askUndone.left.map((l) => (
                      <li key={`${l.student}-${l.course}`}>
                        <span className="mono">{l.student}</span> · <span className="mono">{l.course}</span>: {l.reason}
                      </li>
                    ))}
                  </ul>
                )}
              </Notice>
            )}
            {versions === null ? (
              <p className="small muted">{listError ? "Not available." : "Loading…"}</p>
            ) : (
              <ol className={styles.versions}>
                {[...versions].reverse().map((v) => (
                  <li key={v.id} aria-current={v.id === version.id ? "true" : undefined}>
                    {/* QA U10 (round 9): "Version 5 · Undo · latest" in words; the kind stays on data-kind for scripts */}
                    <p className="strong" data-kind={v.kind}>
                      {versionLabel(v, { latest: v.id === run.headVersionId, viewing: v.id === version.id })}
                    </p>
                    <p className="tiny muted">
                      {v.actor} · {when(v.createdAt)}
                    </p>
                    {(v.changes?.length || v.change) && (
                      <p className="small mono">
                        {(v.changes?.length ? v.changes : v.change ? [v.change] : []).map((c, i) => (
                          <span key={`${c.student}-${c.course}-${i}`}>
                            {i > 0 ? "; " : ""}
                            {c.student} · {c.course}{" "}
                            {c.from === c.to
                              ? c.to?.split(" ")[1]
                              : `${c.from?.split(" ")[1] ?? "—"} → ${c.to?.split(" ")[1] ?? "—"}`}
                          </span>
                        ))}
                      </p>
                    )}
                    {v.reason && <p className="small">“{v.reason}”</p>}
                    <p className="tiny muted">
                      {v.diffCounts.changed} changed · {v.diffCounts.added} added · {v.diffCounts.removed} removed
                    </p>
                    <div className="cluster">
                      {v.id !== run.headVersionId && canEdit && (
                        <Button size="sm" disabled={!ctl.editable} onClick={() => setRestoreTarget(v)}>
                          Restore this version
                        </Button>
                      )}
                      {/* round 8: an Ask plan is undone later, row by row, while nothing has undone it yet */}
                      {v.via === "ask" && !!v.changes?.length && !v.revertOf && run.id === term.headRunId && canEdit && !undoneAsk.has(v.id) && (
                        <AskUndoButton
                          termId={term.id}
                          versionId={v.id}
                          versionNumber={v.number}
                          rows={v.changes.length}
                          label="Undo this Ask change"
                          variant="secondary"
                          disabled={!ctl.editable}
                          onDone={(res) => {
                            ctl.landed(res.versionId);
                            setAskUndone({ text: undoneLine(res, v.changes?.length ?? 0), left: res.left });
                          }}
                        />
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            )}
            {/* the production label rule (round 9): the run number, the seed and the lock count are behind Details */}
            <RunDetails>
              Run #{run.number}
              {run.label ? ` (${run.label})` : ""} · on screen: version {version.number} · seed {run.settings.seed} · {lockedRows.toLocaleString("en-US")}{" "}
              locked {lockedRows === 1 ? "placement" : "placements"}
              {run.seededFromMaster ? ` · ${run.seededFromMaster.kept.toLocaleString("en-US")} kept from the Master sheet at the first build` : ""}
            </RunDetails>
          </Panel>
        </div>

        {/* ---------------- right: student card + week, move panel ---------------- */}
        <div className="stack">
          {student ? (
            <div className={styles.top}>
              <Panel className={styles.studentPanel} flush>
                <header className={styles.studentHead}>
                  <span className={`avatar ${styles.avatar}`} aria-hidden>
                    {(student.name || student.andrewId).slice(0, 2).toUpperCase()}
                  </span>
                  <div className="grow">
                    <h2 className={`mono ${styles.aid}`}>
                      {formatStudent(student.andrewId, student.name)}
                      {originalIdOf(term.id, student.andrewId) ? (
                        <span className="small muted"> · {originalIdOf(term.id, student.andrewId)}</span>
                      ) : null}
                    </h2>
                    <p className="small muted">
                      {student.program} · {exempt.size ? `exempt from ${[...exempt].join(", ")}` : "no exemptions"}
                    </p>
                    {/* 2026-11-20 (the build plan 4): the student's preferences and how they fared in this version */}
                    {preferencesOf(dataset, student.andrewId).map((value) => (
                      <p key={value} className="small muted">
                        {reviewLine(value, preferenceStatus(dataset, student.andrewId, value, version.assignments, run.settings?.usePreferences === true, run.settings?.placeTba !== false))}
                      </p>
                    ))}
                  </div>
                  <div className="cluster">
                    <Chip tone={unitsOk ? "ok" : "warn"}>
                      {target != null ? `${student.scheduledUnits} / ${target} units` : `${student.scheduledUnits} units`}
                    </Chip>
                    <Chip tone={conflicts ? "bad" : "ok"}>
                      {conflicts} {conflicts === 1 ? "conflict" : "conflicts"}
                    </Chip>
                  </div>
                </header>
                <RuledTable
                  caption={`Courses for ${student.andrewId}`}
                  stickyHeader={false}
                  rows={courseRows}
                  rowKey={(r) => r.course}
                  rowClassName={(r) =>
                    [r.course === moveCourse && styles.moving, isChanged(student.andrewId, r.course) && "live-changed"].filter(Boolean).join(" ") || undefined
                  }
                  columns={[
                    {
                      key: "course",
                      header: "Course",
                      render: (r) => (
                        <>
                          <span className="mono strong" data-changed-cell={cellAttr(student.andrewId, r.course)}>
                            {r.course}
                          </span>
                          <br />
                          <span className="small muted">{titleOf.get(r.course)}</span>
                        </>
                      ),
                    },
                    {
                      key: "sec",
                      header: "Sec",
                      mono: true,
                      render: (r) =>
                        r.key ? (
                          <span className="nowrap">
                            {r.key.split(" ")[1]}{" "}
                            {r.locked && <Lock size={13} aria-label="locked" className={styles.lockIcon} />}
                          </span>
                        ) : (
                          "—"
                        ),
                    },
                    {
                      key: "meets",
                      header: "Meets",
                      render: (r) => {
                        const s = r.key ? sectionOf.get(r.key) : undefined;
                        return s ? (
                          <>
                            {meets(s).map((m) => (
                              <span key={m} className={`small ${styles.meets}`}>
                                {m}
                              </span>
                            ))}
                            <Chip tone={MINI_TONE[s.mini]}>
                              {MINI_SHORT[s.mini] === "Full" ? "Full" : `Mini ${s.mini}`}
                            </Chip>
                          </>
                        ) : (
                          <>
                            <Chip tone="bad">Unplaced</Chip>
                            <br />
                            <span className="small">{r.reason}</span>
                          </>
                        );
                      },
                    },
                    {
                      key: "act",
                      header: <span className="sr-only">Actions</span>,
                      render: (r) => (
                        <div className={styles.actions}>
                          {!canEdit ? null : r.course === moveCourse ? (
                            <Chip tone="red">Moving</Chip>
                          ) : (
                            <Button
                              size="sm"
                              variant="ghost"
                              data-move={r.course}
                              onClick={() => setHash(`${student.andrewId}/${r.course}`)}
                              aria-label={`${r.key ? "Move" : "Place"} ${r.course} for ${student.andrewId}`}
                            >
                              {r.key ? "Move" : "Place"}
                            </Button>
                          )}
                          {r.key && canEdit && (
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={r.locked ? Lock : LockOpen}
                              aria-pressed={r.locked}
                              aria-label={`${r.locked ? "Unlock" : "Lock"} ${r.key} for ${student.andrewId}`}
                              title={
                                r.locked ? "Locked: re-runs keep it. Click to unlock." : "Lock so re-runs keep it"
                              }
                              disabled={!ctl.editable}
                              onClick={() => setLockTarget({ course: r.course, key: r.key!, locked: r.locked })}
                            />
                          )}
                        </div>
                      ),
                    },
                  ]}
                />
                <footer className={styles.studentFoot}>
                  {canEdit && <label className="cluster">
                    <span className="small muted">Add a course</span>
                    <select
                      className="input"
                      aria-label={`Add a course for ${student.andrewId}`}
                      value=""
                      disabled={!ctl.editable}
                      onChange={(e) => {
                        if (e.target.value) setHash(`${student.andrewId}/${e.target.value}`);
                      }}
                    >
                      <option value="">Add a course…</option>
                      {[...new Set(dataset.sections.map((s) => s.course))]
                        .filter((c) => !courseRows.some((r) => r.course === c && r.key))
                        .sort()
                        .map((c) => {
                          // 2026-11-20: a course of an either-or set the student already takes another course of is a
                          // switch (the move panel starts with the held course in "Also drop")
                          const held = exempt.has(c) ? null : heldAlternative(dataset, version.assignments, student.andrewId, c);
                          return (
                            // 2026-11-09: an exempt course can't be placed (the old override is gone); it stays listed, disabled
                            <option key={c} value={c} disabled={exempt.has(c)}>
                              {exempt.has(c) ? `${c} (exempt)` : held ? `${c} (switch from ${held.course})` : c}
                              {titleOf.get(c) ? ` · ${titleOf.get(c)}` : ""}
                            </option>
                          );
                        })}
                    </select>
                  </label>}
                  <Chip tone="m1">Mini 1: {student.mini1Units} units</Chip>
                  <Chip tone="m2">Mini 2: {student.mini2Units} units</Chip>
                  <span className="small muted">
                    {student.mini1Units === student.mini2Units
                      ? "Balanced"
                      : `${Math.abs(student.mini1Units - student.mini2Units)} units apart`}
                  </span>
                </footer>
              </Panel>

              <Panel title="Week preview" actions={<span className="small muted">Both minis</span>}>
                <Timetable blocks={blocks} hourPx={24} label={`Week of ${student.andrewId}`} />
                <ul className={`legend ${styles.weekLegend}`}>
                  {proposed ? (
                    <>
                      <li>
                        <span className="swatch swatch--ghost" aria-hidden />
                        proposed: <span className="mono">{proposed}</span>
                      </li>
                      <li>
                        <span className="swatch swatch--struck" aria-hidden />
                        struck = current
                      </li>
                    </>
                  ) : (
                    <>
                      <li>
                        <span className="swatch swatch--full" aria-hidden />
                        Full
                      </li>
                      <li>
                        <span className="swatch swatch--m1" aria-hidden />
                        M1
                      </li>
                      <li>
                        <span className="swatch swatch--m2" aria-hidden />
                        M2
                      </li>
                    </>
                  )}
                </ul>
              </Panel>
            </div>
          ) : (
            <Notice>No student matches these filters.</Notice>
          )}

          {student && moveCourse && canEdit && (
            <MovePanel
              key={previewKey}
              loaded={{ term, run, version, dataset, report }}
              aid={student.andrewId}
              course={moveCourse}
              title={titleOf.get(moveCourse) ?? ""}
              current={current}
              exempt={exempt.has(moveCourse)}
              preview={pv?.result ?? null}
              previewError={pv?.error ?? null}
              pick={pick}
              onPick={(to) => previewKey && setPicked({ key: previewKey, to })}
              editable={ctl.editable}
              dropOptions={mine
                .filter((a) => a[1] !== moveCourse)
                .map((a) => ({ course: a[1], key: a[2] }))}
              swapCandidates={version.assignments
                .filter((a) => a[1] === moveCourse && a[0] !== student.andrewId)
                .map((a) => ({
                  andrewId: a[0],
                  name: studentNameOf(dataset.students, a[0]),
                  section: a[2].split(" ")[1] ?? a[2],
                }))}
              commit={ctl.commit}
              onOpenCourse={(c) => setHash(`${student.andrewId}/${c}`)}
              onClose={() => {
                const c = moveCourse;
                setHash(student.andrewId);
                // back to the row's Move button (it replaces the "Moving" chip once the panel closes)
                requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-move="${c}"]`)?.focus());
              }}
            />
          )}
        </div>
      </div>

      <ReasonDialog
        open={!!lockTarget}
        title={lockTarget ? `${lockTarget.locked ? "Unlock" : "Lock"} ${lockTarget.key} for ${aid}` : ""}
        confirmLabel={lockTarget?.locked ? "Unlock" : "Lock"}
        onClose={() => setLockTarget(null)}
        onConfirm={async (reason) => {
          if (!lockTarget || !aid) return;
          const { course, locked } = lockTarget;
          await ctl.commit(
            {
              kind: locked ? "unlock" : "lock",
              baseVersionId: version.id,
              reason,
              change: { student: aid, course }, // Next flips that one lock on the base version
            },
            // no report priming: suggest_fix depends on locks, so the new version gets a fresh report
          );
          setLockTarget(null);
        }}
      >
        <p className="small muted">
          {lockTarget?.locked
            ? "Re-runs will be free to move this student in this course again."
            : "Re-runs with “Keep locked assignments” will never move this student out of this section."}
        </p>
      </ReasonDialog>

      <ReasonDialog
        open={!!restoreTarget}
        required={false}
        title={restoreTarget ? `Restore version ${restoreTarget.number}` : ""}
        confirmLabel="Restore this version"
        onClose={() => setRestoreTarget(null)}
        onConfirm={async (reason) => {
          if (!restoreTarget) return;
          await ctl.commit({
            kind: "restore",
            baseVersionId: version.id,
            fromVersionId: restoreTarget.id,
            ...(reason ? { reason } : {}),
          });
          setRestoreTarget(null);
        }}
      >
        <p className="small muted">
          Saves a copy of version {restoreTarget?.number} as version {run.versionCounter + 1}. Every version in between
          stays in the list and can be restored later.
        </p>
      </ReasonDialog>
    </>
  );
}

function describe(e: AuditEvent): string {
  return describeStudentEvent(e);
}
