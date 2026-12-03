"use client";
// 05 · Review results: ledger figures, section balance, how the schedule was made, warnings, unplaced requests.
// Round 9 wave 2 (QA U5): the title is "Review results" with no run stamp; the run and version numbers, the lock count
// and the input versions sit behind How this schedule was made's Details toggle; "Draft" is said once, on Export.
// Round 9 (review): a run that isn't the working draft still says so in the header (Final, Test run, Older run).
import { IfCanEdit } from "@/components/Allowed";
import { CalendarDays, Check, CircleCheck, GitCompareArrows, Pencil } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "@/components/AppProvider";
import { ArchiveFilingNotice } from "@/components/ArchiveFilingNotice";
import { CheckPanel } from "@/components/CheckPanel";
import { StaffRequirementReview } from "@/components/SchedulingClarifications";
import { unmetRequirementCourses } from "@/lib/scheduling-flags";
import { PageHeader } from "@/components/PageHeader";
import { ProblemTable } from "@/components/ProblemTable";
import { RuledTable } from "@/components/RuledTable";
import { RunDetails } from "@/components/RunDetails";
import { Button, ButtonLink, Chip, LedgerFigure, LedgerFigures, Notice, Panel, SeatBar } from "@/components/ui";
import * as api from "@/lib/api";
import {
  SETTINGS_DEFAULTS,
  type Assignment,
  type AuditEvent,
  type Dataset,
  type DatasetMeta,
  type Mini,
  type Run,
  type SectionRow,
  type Unplaced,
} from "@/lib/types";
import { fridayOverlaps, unresolvedTimes } from "@/lib/final-check";
import { dropRequirementActions, dropRequirementPreview, noSectionAdvice, noSectionGroups } from "@/lib/no-section-drops";
import { originalIdOf } from "@/lib/original-ids";
import { overMaxFigure, overMaxFigureLine, overMaxText, overMaxWarnings, type OverMaxFigure } from "@/lib/over-max";
import { uploadRecordId } from "@/lib/dataset-source";
import { isProgramCourse, programCourses } from "@/lib/program-use";
import { ShowEveryClass, useShowEveryClass } from "@/components/ShowEveryClass";
import { foldSummary } from "@/lib/warning-fold";
import { foldWarningLines, runLine, uploadLines, type WarningLine } from "@/lib/warning-lines";
import { acksFromEvents, groupProblems, ofKind, openCount, type ProblemGroup, type ProblemId, overMaxEventGroups } from "@/lib/problems";
import { reasonLine } from "@/lib/reason-now";
import { keepNewer } from "@/lib/run-events";
import { runEvents } from "@/lib/run-events-tab";
import { requestsPlacedLine, runStateWord, sourceVerb } from "@/lib/run-words";
import { when } from "@/lib/time-text";
import { clearScheduleJustBuilt, takeScheduleJustBuilt } from "@/lib/session";
import { takeCheckAfterBuild } from "@/lib/check-after-build";
import { DAY_NAMES, fmtMinutes } from "@/lib/timetable";
import { showToast } from "@/lib/toast";
import { SectionCapacity } from "./SectionCapacity";
import { WithdrawalPreviewPanel } from "./WithdrawalPreviewPanel";
import { SPREAD_OK } from "@/lib/spread";
import { belowTargetCount, changedTargetsLine, changedUnitTargets, hasUnitTargets, legacyExemptionsLine, legacyGroupExemptions } from "@/lib/units";
import {
  longDayDetails,
  inputVersions,
  localSectionRows,
  MINI_TONE,
  scarcest,
  spreadCause,
  spreadNote,
} from "./logic";
import styles from "./page.module.css";
import dlg from "./shared.module.css";
import { errorText, latestOf, ProgramBar, RunGate, RunStateStamp, useRunReport, type Loaded } from "./shared";

const MINI_LABEL: Record<Mini, string> = { "1": "Mini 1", "2": "Mini 2", F: "Full" };

export default function ResultsPage() {
  const state = useRunReport();
  const { run } = state;
  const { term } = useApp();
  const [justBuilt, setJustBuilt] = useState(false);
  useEffect(() => {
    // One-shot flag from Build schedule (client-only; latch survives Strict Mode remount).
    // eslint-disable-next-line react-hooks/set-state-in-effect -- session flag is not available during SSR
    setJustBuilt(takeScheduleJustBuilt());
  }, []);
  useEffect(() => {
    if (!justBuilt) return;
    const id = window.setTimeout(() => clearScheduleJustBuilt(), 10_000);
    return () => window.clearTimeout(id);
  }, [justBuilt]);
  return (
    <>
      <PageHeader
        title="Review results"
        flowStep={3}
        stamps={run && term && <RunStateStamp run={run} term={term} />}
        actions={
          <>
            <ButtonLink href="/grid" icon={CalendarDays}>Class calendar</ButtonLink>
            <ButtonLink href="/history#compare" icon={GitCompareArrows}>
              Compare runs
            </ButtonLink>
            <ButtonLink href="/review" variant="primary" icon={Pencil}>
              Students
            </ButtonLink>
          </>
        }
      >
        The numbers behind this schedule: how many students are fully placed, which sections are full or empty, and
        which requests still need a person. Fix individual students on the Students page.
      </PageHeader>
      {run && (run.summary.unplaced || run.summary.hardConflicts || justBuilt) && (
        <Notice
          tone={run.summary.unplaced || run.summary.hardConflicts ? "warn" : "ok"}
          title={
            run.summary.unplaced || run.summary.hardConflicts
              ? [
                  "Schedule built",
                  run.summary.unplaced
                    ? `${run.summary.unplaced} request${run.summary.unplaced === 1 ? "" : "s"} need a manual placement`
                    : null,
                  run.summary.hardConflicts
                    ? `${run.summary.hardConflicts} time conflict${run.summary.hardConflicts === 1 ? "" : "s"}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")
              : "Schedule built"
          }
        >
          {run.summary.unplaced || run.summary.hardConflicts
            ? "Open the Students page to place leftover requests or review flagged overrides, then export when you are happy."
            : "The schedule is ready. Check the totals below — then adjust students or export when you are happy."}
        </Notice>
      )}
      {run && <ArchiveFilingNotice runId={run.id} />}
      <RunGate state={state}>{(d) => <Results {...d} />}</RunGate>
    </>
  );
}

function Results({ term, run, version, dataset, report }: Loaded) {
  const router = useRouter();
  const { canEdit, user, versionId: selected } = useApp();
  // the run's acknowledgements ("Override, that's OK" on a problem table). PR Q: the run's own events, held in the tab;
  // a new version (or a page change) asks only for what was recorded since (run-events.ts), never the whole log
  const [events, setEvents] = useState<AuditEvent[]>([]);
  // what kept them from being read (the daily database limit, say): problems accepted earlier would show as open
  const [eventsError, setEventsError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    runEvents.load(term.id, [run.id]).then(
      (es) => {
        if (!live) return;
        // merged, not replaced: an acknowledgement made while the read was on its way stays (review of eb7414b)
        setEvents((held) => keepNewer(held, es, [run.id]));
        setEventsError(null);
      },
      (e) => live && setEventsError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [term.id, run.id, version.id]);
  const [peek, setPeek] = useState<string | null>(null);
  const [showLongDays, setShowLongDays] = useState(false);
  const [datasets, setDatasets] = useState<DatasetMeta[] | null>(null);
  const [datasetsError, setDatasetsError] = useState<string | null>(null);
  const [source, setSource] = useState<Run | null>(null);
  const [dropCourse, setDropCourse] = useState<string | null>(null);
  const [dropBusy, setDropBusy] = useState(false);
  const [dropError, setDropError] = useState<string | null>(null);
  const sourceRunId = run.source?.runId;
  // round 10 (integration): an older version opened from History is read only (V2), and a term that isn't open takes
  // no edits here, the Students page's rule: no Drop button the server would refuse
  const editable = term.status === "open" && version.id === latestOf(term, run).headVersionId;
  // 2026-11-20 (build-check.ts): the check after a build, for an editor on the head of an open term. Right after a
  // build saved (build-schedule.ts marks the run) it starts once on its own; "Check this schedule" runs it again
  const checkable = canEdit && editable && run.id === term.headRunId;
  // 2026-11-25 review: the check's panel stays mounted while the tab moves to a newer head it just saved (an automatic
  // correction, an Apply or an Undo from the panel): the terms list has the new head before its rows load, and the
  // panel was unmounted then and mounted blank again, which also ran the automatic check a second time
  const movingToHead = selected !== version.id && selected === latestOf(term, run).headVersionId;
  const checkPanel = checkable || (canEdit && term.status === "open" && movingToHead && run.id === term.headRunId);
  const [autoCheck, setAutoCheck] = useState<string | null>(null);
  useEffect(() => {
    const marked = takeCheckAfterBuild(term.id);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the session flag is not available during SSR
    if (marked !== null && marked === run.id && run.id === term.headRunId) setAutoCheck(`${term.id}/${run.id}`);
  }, [term.id, run.id, term.headRunId]);
  useEffect(() => {
    api.listDatasets(term.id).then(
      (r) => setDatasets(r.datasets),
      (e) => setDatasetsError(errorText(e)), // not "no datasets": the input versions and import warnings are unknown
    );
  }, [term.id]);
  useEffect(() => {
    if (sourceRunId && sourceRunId !== run.id)
      api.getRun(term.id, sourceRunId).then(
        (r) => setSource(r.run),
        () => setSource(null),
      );
  }, [term.id, run.id, sourceRunId]);

  const s = report?.summary ?? run.summary;
  const programBar = (
    <ProgramBar
      dataset={dataset}
      assignments={version.assignments}
      unplaced={version.unplaced}
      find={(aid) => setPeek(aid)}
    />
  );
  const rows = report?.sectionReport ?? localSectionRows(dataset.sections, version.assignments);
  // round 9 (QA D1, D2): the Dashboard's rule and words: a shared room against the sum of its maxes, only an overage
  // above 0, a shared max under 5 as "check the data", each section written by overMaxText
  // PR #131 review (Codex): with the dataset's marker, the figure reads the typed max, never the room-sized limit
  const overFigure = useMemo(() => overMaxFigure(dataset.sections, version.assignments, dataset.recordsMax), [dataset.sections, version.assignments, dataset.recordsMax]);
  // the sections an event of the figure names (a room event names every section in it), for the course rows' chip
  const overKeys = new Set(overFigure.over.flatMap((o) => (o.kind === "room" ? o.members : [o.key])));
  // round 9: students below their program's core-unit target (units placed + units their exemptions free − target);
  // the figure shows only when a target exists. Round 9 (review): the targets this run was built with (Build applies
  // the term's at each build), the same as its files and its Final check; a target changed since says to build again
  const belowTarget = useMemo(
    () => (hasUnitTargets(dataset) ? belowTargetCount(dataset, version.assignments, run.programs) : null),
    [dataset, version.assignments, run.programs],
  );
  const targetsChanged = changedUnitTargets(dataset, term.unitTargets, run.programs);
  const worst = rows.reduce<SectionRow | null>((w, r) => (r.courseSpread !== null && (!w || r.courseSpread > (w.courseSpread ?? -1)) ? r : w), null);
  // the locked rows and prior enrollment in the worst course's fullest section, as a note: the colour stays SPREAD_OK's (B4)
  const cause = spreadCause(rows, version.assignments);
  // round 8.2 (review §4.4): only while the tile is amber; at SPREAD_OK or less there is nothing to look into there
  const causeNote = s.maxSectionSpread > SPREAD_OK ? spreadNote(cause) : "";
  // round 9 wave 2: the run it came from, without its number (that is under Details). Round 9 (review): only a restore
  // is a copy; a build starts from the previous schedule (run.source is its base) and is built on it
  const prevLong =
    source && source.id !== run.id ? ` · was ${source.summary.studentsWithLongDays} in the run it was ${sourceVerb(run)}` : "";

  // 2026-11-20 (the owner: Erin does not need notes about classes no program uses): the classes the programs use, on
  // the dataset and this version's rows (program-use.ts); null when there are no programs (every class)
  const programUse = useMemo(
    () => programCourses(dataset, [...version.assignments, ...version.unplaced]),
    [dataset, version.assignments, version.unplaced],
  );
  // 2026-11-20: Section balance lists the classes the programs use and any course with a section OVER ROOM, unless
  // "Show every class" is on; the rows still come from the whole report (loads and spreads count every class)
  const [everyBalance, setEveryBalance] = useShowEveryClass("balance");
  const courses = useMemo(() => {
    const order = [...new Set([...dataset.programs.flatMap((p) => p.coreCourses), ...rows.map((r) => r.course)])];
    const overRoom = new Set(rows.filter((r) => r.roomEvent).map((r) => r.course));
    const keep = (course: string) => everyBalance || overRoom.has(course) || isProgramCourse(programUse, course);
    return order.filter(keep).map((course) => rows.filter((r) => r.course === course)).filter((g) => g.length);
  }, [dataset, rows, everyBalance, programUse]);
  const hiddenCourses = useMemo(
    () => (everyBalance ? 0 : new Set(rows.map((r) => r.course)).size - new Set(courses.map((g) => g[0].course)).size),
    [everyBalance, rows, courses],
  );

  // Every problem count opens a table grouped by pattern (the owner's direction, 2026-10-29): conflicts, unplaced
  // requests, sections over the max and warnings, each pattern with its students and "Override, that's OK" / "Let me fix"
  // 2026-11-20 (the owner: Erin does not need notes about classes no program uses): only the upload's lines the
  // converter marked can fold, and only for a class no program uses (warning-fold.ts); every other line shows
  const warningFold = useMemo(() => {
    return foldWarningLines(warningLines(run, rows, overFigure, datasets, dataset), programUse);
  }, [run, rows, overFigure, datasets, dataset, programUse]);
  const warnings = useMemo(() => warningFold.shown.map((l) => l.text), [warningFold]);
  const placeTba = run.settings?.placeTba !== false; // the run's TBA answer: "no" never offers a class with no set time
  const problems = useMemo(
    () =>
      groupProblems({
        dataset,
        assignments: version.assignments,
        unplaced: version.unplaced,
        suggestFix: report?.suggestFix,
        warnings,
        acks: acksFromEvents(events, run.id),
        runNumber: run.number,
        locks: { masterLocked: run.masterLocked, origins: version.lockOrigins },
        fireLimit: run.fireLimit, // EGM review: every student the build's fire limit transferred, flagged
        placeTba,
      }),
    [dataset, version.assignments, version.unplaced, report?.suggestFix, warnings, events, run.id, run.number, run.masterLocked, version.lockOrigins, run.fireLimit, placeTba],
  );
  // the owner's rule (2026-11-05): Friday overlaps are allowed and TBA sections have no time to check, so each has a
  // figure of its own beside the Mon–Thu time conflicts and the unplaced requests
  const fridays = useMemo(() => fridayOverlaps(dataset, version.assignments), [dataset, version.assignments]);
  const tbaTimes = useMemo(() => unresolvedTimes(dataset, version.assignments), [dataset, version.assignments]);
  const tbaSections = [...new Set(tbaTimes.map(([, k]) => k))].sort();
  const conflictGroups = ofKind(problems, "conflict");
  const unplacedGroups = ofKind(problems, "unplaced");
  const fireGroups = ofKind(problems, "fire");
  const fireOpen = openCount(problems, "fire");
  const overGroups = ofKind(problems, "over_max");
  const conflictsOpen = openCount(problems, "conflict");
  const unplacedOpen = openCount(problems, "unplaced");
  const readOnly = !canEdit || term.status !== "open";
  const onAcknowledge = async (id: ProblemId) => {
    try {
      const { event } = await api.postAudit(term.id, { action: "acknowledge", runId: run.id, versionId: version.id, item: id });
      runEvents.remember(term.id, event);
      setEvents((es) => [event, ...es.filter((e) => e.id !== event.id)]);
    } catch (e) {
      showToast({ tone: "bad", title: "Couldn't record that", text: errorText(e) });
    }
  };
  const onFix = (g: ProblemGroup) => router.push(g.fixHref);

  const longRows = useMemo(() => {
    const byKey = new Map(dataset.sections.map(sec => [`${sec.course} ${sec.section}`, sec]));
    const byStudent = new Map<string, typeof dataset.sections>();
    for (const [aid, , key] of version.assignments) {
      const sec = byKey.get(key);
      if (sec) byStudent.set(aid, [...(byStudent.get(aid) ?? []), sec]);
    }
    return dataset.students.flatMap(st => longDayDetails(byStudent.get(st.andrewId) ?? [], run.settings.maxDaySpanMinutes)
      .map(d => ({ ...d, aid: st.andrewId, name: st.name, program: st.program })));
  }, [dataset, version.assignments, run.settings.maxDaySpanMinutes]);

  return (
    <>
      {programBar}
      {eventsError && (
        <Notice tone="warn" title="Accepted problems couldn't be read">
          {eventsError} Until they can, a problem accepted earlier with &ldquo;Override, that&apos;s OK&rdquo; shows as open.
        </Notice>
      )}
      {checkPanel && <CheckPanel key={`${user.uid}/${run.id}`} termId={term.id} runId={run.id} versionId={version.id} versionNumber={version.number} autoStart={autoCheck === `${term.id}/${run.id}`} onAutoStart={() => setAutoCheck(null)} />}
      {checkable && run.status !== "final" && run.kind !== "baseline" && (
        <WithdrawalPreviewPanel key={`${user.uid}/${term.id}/${run.id}/${version.id}`} term={term} run={run} version={version} dataset={dataset} />
      )}
      {noSectionGroups(version.unplaced).map((g) => (
        <Notice key={g.course} tone="warn" title={`${g.course}: ${g.students.length} student${g.students.length === 1 ? "" : "s"} need a section`}>
          {noSectionAdvice(g.course, g.students.length)}{" "}
          {editable && (
            <IfCanEdit>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setDropError(null);
                  setDropCourse(g.course);
                }}
              >
                Drop this requirement for all {g.students.length}
              </Button>
            </IfCanEdit>
          )}
        </Notice>
      ))}
      {editable && dropCourse && (
        <Notice tone="warn" title={`Drop ${dropCourse} for ${noSectionGroups(version.unplaced).find((g) => g.course === dropCourse)?.students.length ?? 0} students?`}>
          {(() => {
            const g = noSectionGroups(version.unplaced).find((x) => x.course === dropCourse);
            const rows = g ? dropRequirementPreview(g.students, dataset.students) : [];
            const programs = [...new Set(rows.map((r) => r.program).filter(Boolean))];
            return (
              <>
                <p className="small">
                  This writes one undoable batch
                  {programs.length ? ` for ${programs.join(", ")}` : ""}.
                </p>
                {rows.length > 0 && (
                  <ul className="small" style={{ margin: "8px 0", paddingLeft: 18, maxHeight: 160, overflow: "auto" }}>
                    {rows.slice(0, 40).map((r) => (
                      <li key={r.andrewId}>
                        <span className="mono">{r.name ? `${r.andrewId} · ${r.name}` : r.andrewId}</span>
                        {r.program ? ` · ${r.program}` : ""}
                      </li>
                    ))}
                    {rows.length > 40 && <li>…and {rows.length - 40} more</li>}
                  </ul>
                )}
              </>
            );
          })()}
          {dropError && <span className="bad">{dropError}</span>}
          <div className="cluster" style={{ marginTop: 8 }}>
            <Button size="sm" variant="ghost" onClick={() => setDropCourse(null)} disabled={dropBusy}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={dropBusy}
              onClick={() => {
                const g = noSectionGroups(version.unplaced).find((x) => x.course === dropCourse);
                if (!g) return;
                setDropBusy(true);
                void api
                  .createVersion(term.id, run.id, {
                    kind: "batch",
                    baseVersionId: version.id,
                    reason: `drop ${g.course} requirement (no sections this term)`,
                    actions: dropRequirementActions(g.course, g.students),
                    confirmRequirementDrops: true,
                  })
                  .then(() => {
                    setDropCourse(null);
                    window.location.reload();
                  })
                  .catch((e) => setDropError(errorText(e)))
                  .finally(() => setDropBusy(false));
              }}
            >
              {dropBusy ? "Dropping…" : "Apply drop"}
            </Button>
          </div>
        </Notice>
      )}
      <StudentPeek
        aid={peek}
        dataset={dataset}
        assignments={version.assignments}
        unplaced={version.unplaced}
        placeTba={placeTba}
        onClose={() => setPeek(null)}
        onAdjust={(id) => router.push(`/review#${id}`)}
      />
      {datasetsError && (
        <Notice
          tone="bad"
          title="Couldn't load the term's uploads (input versions and import warnings)"
          actions={
            <Button size="sm" onClick={() => window.location.reload()}>
              Try again
            </Button>
          }
        >
          {datasetsError}
        </Notice>
      )}
      <LedgerFigures label="Totals">
        <LedgerFigure
          label="Time conflicts (Mon–Thu)"
          value={<a href="#overrides" aria-label={`${conflictsOpen} time conflicts: view the list`}>{conflictsOpen}</a>}
          sub={s.hardConflicts > conflictsOpen ? `Checked independently · ${s.hardConflicts - conflictsOpen} accepted` : "Checked independently"}
          tone={conflictsOpen ? "bad" : "ok"}
        />
        <LedgerFigure
          label="Friday overlaps (allowed)"
          value={fridays.length}
          sub={
            fridays.length
              ? `${new Set(fridays.map(([aid]) => aid)).size} student(s) · not a conflict`
              : "no classes overlap on a Friday"
          }
          tone="ok"
        />
        <LedgerFigure
          label="Times not set (TBA)"
          value={tbaTimes.length}
          sub={tbaSections.length ? `placements in ${tbaSections.slice(0, 3).join(", ")}${tbaSections.length > 3 ? ` +${tbaSections.length - 3}` : ""} · can't be checked for clashes` : "every placed section has a time"}
          tone={tbaTimes.length ? "warn" : "ok"}
        />
        <LedgerFigure
          label="Needs attention"
          value={<a href="#unplaced" aria-label={`${unplacedOpen} unplaced requests: view exact reasons`}>{unplacedOpen}</a>}
          sub={<a href="#unplaced">{requestsPlacedLine(s.assignments, s.assignments + s.unplaced)} · View exact reasons →</a>}
          tone={unplacedOpen ? "bad" : "ok"}
        />
        <LedgerFigure
          label={<span title="largest gap between a course's sections, each measured from its target by section max">Max section spread</span>}
          value={s.maxSectionSpread}
          sub={
            worst ? `seats off its share of the course · ${worst.course}${causeNote}` : "seats off its share of the course"
          }
          tone={s.maxSectionSpread <= SPREAD_OK ? "ok" : "warn"}
        />
        {/* The count holds rooms past their seats and sections past their max (the planning target). 2026-11-19 (build
            plan 8.2): a room past its seats is a warning the office can accept, so the figure is yellow, as the
            Dashboard's room figure is; an accepted room stays in the count and the table below says who accepted it */}
        <LedgerFigure
          label="Over the max or a room's seats"
          value={overFigure.over.length}
          sub={overGroups.length ? <a href="#over-max">{overMaxFigureLine(overFigure)} · View sections →</a> : overMaxFigureLine(overFigure)}
          tone={overFigure.over.length || overFigure.checkData.length ? "warn" : "ok"}
        />
        {belowTarget !== null && (
          <LedgerFigure
            label="Below unit target"
            value={belowTarget}
            sub={
              targetsChanged.length
                ? changedTargetsLine(targetsChanged)
                : "students whose units, plus what their exemptions free, are under their program's target"
            }
            tone={belowTarget ? "warn" : "ok"}
          />
        )}
        <LedgerFigure
          label="Students with a long day"
          value={<a href="#long-days" onClick={() => setShowLongDays(true)} aria-label={`${s.studentsWithLongDays} students with long days: view details`}>{s.studentsWithLongDays}</a>}
          sub={<a href="#long-days" onClick={() => setShowLongDays(true)}>&gt; {run.settings.maxDaySpanMinutes / 60} h span{prevLong} · View students & times →</a>}
        />
        {/* round 9 wave 2 (QA U7): "Mini balance: 7.7 units apart on average (best is 0)" */}
        <LedgerFigure
          label="Mini balance"
          value={s.meanMiniImbalanceUnits.toFixed(1)}
          sub="units apart on average (best is 0)"
        />
      </LedgerFigures>

      <SectionCapacity rows={rows} dataset={dataset} assignments={version.assignments} use={programUse} />

      {conflictGroups.length > 0 && (
        <section id="overrides" aria-label="Flagged overrides" className={styles.detailSection}>
          <Panel
            title={
              <>
                Flagged overrides <Chip tone={conflictsOpen ? "bad" : "warn"}>{conflictsOpen}</Chip>
              </>
            }
            flush
            actions={
              <p className="small muted">
                Time clashes a stored past year’s schedule carries, or a run saved before the rule; a new build never makes one. They count in the conflict total and in exports.
              </p>
            }
          >
            <ProblemTable kind="conflict" groups={conflictGroups} onAcknowledge={onAcknowledge} onFix={onFix} readOnly={readOnly} />
          </Panel>
        </section>
      )}
      <section id="unplaced" aria-label="Needs attention details" className={styles.detailSection}>
      <Panel
        title={
          <>
            Needs attention{" "}
            <Chip tone={unplacedOpen ? "bad" : "ok"}>{unplacedOpen}</Chip>
          </>
        }
        flush
        actions={
          <p className="small muted">Suggested fixes are previews; nothing changes until you apply them in Review.</p>
        }
      >
        <ProblemTable kind="unplaced" groups={unplacedGroups} onAcknowledge={onAcknowledge} onFix={onFix} readOnly={readOnly} empty="Every request was placed." />
        {checkable && unmetRequirementCourses(version.unplaced).length > 0 && (
          <StaffRequirementReview key={`${user.uid}/${term.id}/${run.id}/${version.id}`} termId={term.id} runId={run.id} versionId={version.id} />
        )}
        {fireGroups.length > 0 && (
          // EGM review (2026-11-11): the students the build's fire limit moved out of a full room to another section of
          // the course, kept locked there; flagged for the admin, accepted like a section past its max
          // (2026-11-20, the owner: only locks that are not the Master sheet's own and were not saved with the room
          // confirmed are moved, so a first build has none and a rebuild may)
          <>
            <p className="small" style={{ margin: "12px 16px 4px" }}>
              <strong>Moved by the fire limit</strong> <Chip tone={fireOpen ? "warn" : "ok"}>{fireOpen}</Chip> These
              students were locked in a room past its seats, and the build moved them to another section of their
              course with space and kept them locked there. Those with nowhere to go are in the table above, with the
              room named. A build leaves the Master sheet&apos;s placements and rows saved with the room confirmed
              where they are.
            </p>
            <ProblemTable kind="fire" groups={fireGroups} onAcknowledge={onAcknowledge} onFix={onFix} readOnly={readOnly} />
          </>
        )}
      </Panel>
      </section>
      {overGroups.length > 0 && (
        <section id="over-max" aria-label="Over the max or a room's seats" className={styles.detailSection}>
          <Panel
            title={
              <>
                Over the max or a room&apos;s seats <Chip tone="warn">{overMaxEventGroups(overGroups).length}</Chip>
                {overGroups.length > overMaxEventGroups(overGroups).length && (
                  <Chip tone="info">{overGroups.length - overMaxEventGroups(overGroups).length} to check</Chip>
                )}
              </>
            }
            flush
            actions={<p className="small muted">Move students or raise the max in the Student Services Suite.</p>}
          >
            <ProblemTable kind="over_max" groups={overGroups} onAcknowledge={onAcknowledge} onFix={onFix} readOnly={readOnly} />
          </Panel>
        </section>
      )}
      <section id="long-days" aria-label="Long day details" className={styles.detailSection}>
        <details open={showLongDays} onToggle={e => setShowLongDays(e.currentTarget.open)}>
          <summary className="strong">{s.studentsWithLongDays} students with long days · See first/last class, duration and sections</summary>
          <p className="small muted">Span includes gaps between classes, measured separately in each mini. Build again to try compatible section swaps that shorten days while preserving section loads and locks.</p>
          <RuledTable caption="Students with long days" empty="No student has a day above this run's limit."
            rows={longRows}
            rowKey={r => `${r.aid}/${r.mini}/${r.day}`}
            columns={[
              { key: "id", header: "Student", render: r => <ButtonLink href={`/review#${r.aid}`} size="sm">{r.name ? `${r.aid} · ${r.name}` : r.aid}</ButtonLink> },
              { key: "program", header: "Program", render: r => r.program },
              { key: "day", header: "When", render: r => `Mini ${r.mini} · ${DAY_NAMES[r.day]}` },
              { key: "span", header: "First → last class", render: r => `${fmtMinutes(r.start)} – ${fmtMinutes(r.end)} (${((r.end-r.start)/60).toFixed(1)} h)` },
              { key: "classes", header: "Sections", render: r => r.sections.join(", ") },
            ]} />
        </details>
      </section>

      <div className={styles.split}>
        <Panel
          title="Section balance"
          flush
          actions={
            <ul className="legend" aria-label="Legend">
              <li>
                <span className="swatch swatch--run" aria-hidden />
                This run
              </li>
              <li>
                <span className="swatch swatch--others" aria-hidden />
                Other schools
              </li>
              <li>
                <span className="swatch swatch--cap" aria-hidden />
                Section max
              </li>
              <li>
                <ShowEveryClass on={everyBalance} onChange={setEveryBalance} hidden={programUse === null} />
              </li>
            </ul>
          }
        >
          {hiddenCourses > 0 && (
            <p className={`small muted ${styles.foot}`}>
              {hiddenCourses.toLocaleString("en-US")} more {hiddenCourses === 1 ? "course is a class" : "courses are classes"} no program uses.
            </p>
          )}
          <RuledTable
            caption="Seats per section, by course"
            zebra={false}
            rows={courses}
            rowKey={(g) => g[0].course}
            columns={[
              {
                key: "course",
                header: "Course",
                width: 190,
                render: (g) => (
                  <div className={styles.course}>
                    <span className="mono strong">{g[0].course}</span>
                    <span className="small muted">{g[0].title}</span>
                    <span className="cluster">
                      {[...new Set(g.map((r) => r.mini))].map((m) => (
                        <Chip key={m} tone={MINI_TONE[m]}>
                          {MINI_LABEL[m]}
                        </Chip>
                      ))}
                    </span>
                  </div>
                ),
              },
              {
                key: "seats",
                header: "Seats per section",
                render: (g) => {
                  const scale = Math.max(...g.map((r) => Math.max(r.totalLoad, r.capacity ?? 0))) * 1.08;
                  return (
                    <div className={styles.bars}>
                      {g.map((r) => (
                        <SeatBar
                          key={r.key}
                          label={r.section}
                          assigned={r.assigned}
                          others={r.existingEnrolled}
                          capacity={r.capacity}
                          scale={scale}
                        />
                      ))}
                    </div>
                  );
                },
              },
              // PR 3: the engine's gap from target; "—" until its report has arrived (the browser keeps no copy)
              { key: "spread", header: "Spread", num: true, mono: true, width: 64, render: (g) => g[0].courseSpread ?? "—" },
              {
                key: "status",
                header: "Status",
                width: 96,
                render: (g) =>
                  g.some((r) => overKeys.has(r.key)) ? (
                    <Chip tone="bad">Over max</Chip>
                  ) : g[0].courseSpread === null ? (
                    <Chip tone="neutral">Checking</Chip>
                  ) : g[0].courseSpread > SPREAD_OK ? (
                    // PR 3: why it is still uneven, the engine's sentence (balance.uneven_reasons), on hover
                    <span title={g.find((r) => r.balanceReason)?.capacityNote}>
                      <Chip tone="warn">Uneven</Chip>
                    </span>
                  ) : (
                    <Chip tone="ok">Balanced</Chip>
                  ),
              },
            ]}
          />
          <p className={`small muted ${styles.foot}`}>
            Each bar is one section: grey = seats held by other schools, ink = this run (red when over), black tick =
            the section max (its Maximum Enrollment, or the room when the sheet has none).
          </p>
        </Panel>

        <div className="stack">
          <Panel title="How this schedule was made">
            <HowMade term={term} run={run} version={version} dataset={dataset} datasets={datasets} source={source} />
          </Panel>
          <Warnings groups={ofKind(problems, "warning")} folded={warningFold.folded} />
        </div>
      </div>


    </>
  );
}

function HowMade({
  term,
  run,
  version,
  dataset,
  datasets,
  source,
}: Pick<Loaded, "term" | "run" | "version" | "dataset"> & { datasets: DatasetMeta[] | null; source: Run | null }) {
  const locked = version.assignments.filter((a) => a[3]).length;
  const scarce = scarcest(dataset.sections, version.assignments, version.unplaced).slice(0, 2);
  // the TBA answer (placeTba) is the term's own answer, not a tuning of the build, so it is not part of "Recommended"
  const recommended = (Object.keys(SETTINGS_DEFAULTS) as (keyof typeof SETTINGS_DEFAULTS)[])
    .filter((k) => k !== "placeTba")
    .every((k) => JSON.stringify(run.settings[k]) === JSON.stringify(SETTINGS_DEFAULTS[k]));
  const origin: Record<Run["kind"], string> = {
    engine: "Built by the scheduler's rules, not by a chatbot: every placement follows the priorities you set. No data leaves the app.",
    reimport: "Imported from a sheet edited in Excel: each accepted row was checked against every rule and locked.",
    restore: "Restored as a copy of an earlier run; that run is unchanged.",
    baseline: "Stored from a past year's Master sheet, not built by the scheduler.",
    withdrawals: "Updated from an earlier draft after staff confirmed student withdrawals.",
  };
  const lines = [
    origin[run.kind],
    run.kind === "engine" &&
      scarce.length > 0 &&
      `Scarcest courses placed first (${scarce.map((c) => `${c.course}: ${c.sections} ${c.sections === 1 ? "section" : "sections"} for ${c.students} students`).join("; ")}).`,
    "Locked placements are kept by the next build, except a lock in a room past its seats that is not the Master sheet's own and was not saved with the room confirmed.",
  ].filter(Boolean) as string[];
  const inputs = datasets && inputVersions(datasets, run.datasetId);
  return (
    <div className="stack-sm">
      <ul className={styles.checks}>
        {lines.map((l) => (
          <li key={l}>
            <Check size={15} aria-hidden />
            {l}
          </li>
        ))}
      </ul>
      <hr className="hairline" />
      <dl className="kv">
        <dt>Built</dt>
        <dd>
          {/* round 9: no build time ("how fast it ran") on any page; timingMs stays stored with the run */}
          {[run.createdBy, when(run.createdAt)].join(" · ")}
        </dd>
        {run.label && (
          <>
            <dt>Label</dt>
            <dd>{run.label}</dd>
          </>
        )}
        <dt>Settings</dt>
        <dd>
          {recommended ? "Recommended" : "Custom priorities"}
        </dd>
      </dl>
      {/* round 9 wave 2 (production label rule): run and version numbers, locks and input versions, for tracing */}
      <RunDetails>
        <dl className="kv">
          <dt>Run</dt>
          <dd>
            #{run.number} · {runStateWord(run, term.headRunId, version.id === latestOf(term, run).headVersionId)}
            {source && source.id !== run.id ? ` · ${sourceVerb(run)} Run #${source.number}` : ""}
          </dd>
          <dt>Version</dt>
          <dd>
            v{version.number} of {run.versionCounter} · {version.kind} · {version.actor} · {when(version.createdAt)}
          </dd>
          <dt>Locked</dt>
          <dd>
            {locked.toLocaleString()} {locked === 1 ? "placement" : "placements"}
          </dd>
          <dt>Inputs</dt>
          <dd>
            {inputs === null
              ? "…"
              : inputs.length
                ? inputs.map(([k, n]) => `${k.replace(/_/g, " ")} v${n}`).join(" · ")
                : "not recorded"}
          </dd>
        </dl>
      </RunDetails>
    </div>
  );
}

function StudentPeek({
  aid,
  dataset,
  assignments,
  unplaced,
  placeTba,
  onClose,
  onAdjust,
}: {
  aid: string | null;
  dataset: Dataset;
  assignments: Assignment[];
  unplaced: Unplaced[];
  /** the run's TBA answer (review, 2026-11-20) */
  placeTba: boolean;
  onClose: () => void;
  onAdjust: (id: string) => void;
}) {
  const { term } = useApp();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (aid && d && !d.open) d.showModal();
    if (!aid && d?.open) d.close();
  }, [aid]);
  const student = dataset.students.find((s) => s.andrewId === aid);
  const mine = aid ? assignments.filter((a) => a[0] === aid) : [];
  const leftover = aid ? unplaced.filter((u) => u[0] === aid) : [];
  const original = term && aid ? originalIdOf(term.id, aid) : null;
  return (
    <dialog ref={ref} className={dlg.dialog} onClose={onClose} aria-labelledby="student-peek">
      <div className="stack-sm">
        <h2 id="student-peek" className="display">
          <span className="mono">{aid}</span>
          {student?.name ? <span className="small"> · {student.name}</span> : null}
          {original ? <span className="small muted"> · {original}</span> : null}
        </h2>
        <p className="small muted">{student?.program ?? "—"} · read-only</p>
        <ul>
          {mine.map((a) => (
            <li key={`${a[1]}/${a[2]}`}>
              <span className="mono">{a[2]}</span>
            </li>
          ))}
          {leftover.map((u) => (
            <li key={`${u[1]}/${u[2]}`}>
              <span className="mono">{u[1]}</span> · {reasonLine(dataset, assignments, u, undefined, undefined, placeTba)}
            </li>
          ))}
          {!mine.length && !leftover.length && <li className="small muted">No placements or leftover requests.</li>}
        </ul>
        <div className="cluster">
          <Button className="push" onClick={onClose}>
            Close
          </Button>
          {aid && (
            <Button variant="primary" icon={Pencil} onClick={() => onAdjust(aid)}>
              Adjust
            </Button>
          )}
        </div>
      </div>
    </dialog>
  );
}

/** The Warnings panel's lines, as it has always collected them: the run's, the over-the-max figure's, the upload's
 *  import warnings and the practice line. The problem groups collapse them by pattern. 2026-11-20: each line says
 *  whether it is the upload's, the only lines that may fold (warning-lines.ts). */
function warningLines(run: Run, rows: SectionRow[], over: OverMaxFigure, datasets: DatasetMeta[] | null, dataset?: Dataset): WarningLine[] {
  const items: string[] = [...run.warnings];
  // 2026-11-05: a run built before the engine said so on a dataset converted before exemptions were kept to their own
  // course: the page says it (the same sentence the engine adds to a new build's warnings), once
  const legacy = dataset ? legacyExemptionsLine(legacyGroupExemptions(dataset)) : "";
  if (legacy && !items.includes(legacy)) items.push(legacy);
  // round 9 (QA D1, D2): the figure's sections, in overMaxText's words (the shared max, never one section's max);
  // round 9 (review): one line per shared room
  items.push(...overMaxWarnings(over.over, rows));
  for (const o of over.checkData) items.push(`${o.key}: ${overMaxText(o)}.`);
  // (a run built after the course picks uses a derived dataset with an empty import report: the upload's is on its base)
  const runDataset = datasets?.find((d) => d.id === run.datasetId);
  const uploadRecord = runDataset ? datasets?.find((d) => d.id === uploadRecordId(runDataset)) ?? runDataset : undefined;
  const upload = uploadLines(uploadRecord?.importReport.warnings ?? []);
  const practice = run.practice ? ["Practice run: no exemptions file was uploaded, so this run can't be marked final."] : [];
  return [...items.map(runLine), ...upload, ...practice.map(runLine)];
}

/** Warnings are read-only: nothing to fix or accept here. */
function Warnings({ groups, folded }: { groups: ProblemGroup[]; folded: readonly WarningLine[] }) {
  // 2026-11-20: the chip counts the lines shown; the upload's notes about classes no program uses are one closed row
  const total = groups.reduce((n, g) => n + (g.count ?? g.rows.length), 0);
  return (
    <Panel
      title={
        <>
          Warnings <Chip tone={total ? "warn" : "ok"}>{total}</Chip>
        </>
      }
      flush={groups.length > 0}
    >
      {groups.length ? (
        <ProblemTable kind="warning" groups={groups} readOnly onFix={() => {}} />
      ) : (
        <p className={styles.none}>
          <CircleCheck size={16} aria-hidden /> Nothing to flag for this run.
        </p>
      )}
      {folded.length > 0 && (
        <details className={styles.foot}>
          <summary className="small muted">{foldSummary(folded.length)}</summary>
          <ul>
            {folded.map((w, i) => (
              <li key={`${i}-${w.text}`} className="small muted">
                {w.text}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Panel>
  );
}
