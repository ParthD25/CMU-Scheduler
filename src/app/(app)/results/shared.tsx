"use client";
// Shared by /results, /review and /grid: the engine report for the current version (cached per version id), the
// header stamp for a run that isn't the working draft, the loading / empty / error states, and a reason prompt on a
// native <dialog>. Times come from @/lib/time-text's when() (round 9: one format, with ET), not from here.
import { CalendarRange, Search } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useApp, useRunData } from "@/components/AppProvider";
import { Button, ButtonLink, Field, Notice, Stamp } from "@/components/ui";
import { engine } from "@/lib/api";
import { getReportPromise, peekReport, primeReport as seedReport, reportKey } from "@/lib/report-cache";
import { setSessionValue, useSessionValue } from "@/lib/session";
import { runStampWord } from "@/lib/run-words";
import { seatsUnreadable } from "@/lib/seats-now";
import { resolveProgramFilter, resolveStudentId } from "@/lib/student-lookup";
import type { VersionWithData } from "@/components/AppProvider";
import type { Assignment, Dataset, ReportResult, Run, TermWithHead, Unplaced, Version } from "@/lib/types";
import { allProgramsStat, programOptionLabel, programStats, programSummary, type ProgramStat } from "./logic";
import styles from "./shared.module.css";

export const errorText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");

/** Seed the cache with reports the engine already returned (apply_move) or that a lock change can't alter. */
export const primeReport = seedReport;

/** Current run + version + dataset (useRunData) plus the engine report for that version. */
export function useRunReport() {
  const data = useRunData();
  const { run, version, dataset, seatsKey } = data; // dataset: each room's seats as a save reads them (useRunData)
  const [state, setState] = useState<{ key: string; report?: ReportResult; error?: string } | null>(null);
  useEffect(() => {
    if (!run || !version || !dataset) return;
    const key = reportKey(version.id, seatsKey);
    const p = getReportPromise(key, () =>
      engine("report", {
        dataset,
        assignments: version.assignments,
        unplaced: version.unplaced,
        settings: run.settings,
        programs: run.programs,
      }),
    );
    let live = true;
    p.then(
      (report) => live && setState({ key, report }),
      (e) => live && setState({ key, error: errorText(e) }),
    );
    return () => {
      live = false;
    };
  }, [run, version, dataset, seatsKey]);
  const shownKey = version ? reportKey(version.id, seatsKey) : null;
  const mine = state && state.key === shownKey ? state : null;
  const primed = shownKey && !mine ? peekReport(shownKey) : undefined;
  return { ...data, report: mine?.report ?? primed ?? null, reportError: mine?.error ?? null };
}

/** Round 9 (review): a word in the page header only when the run on screen isn't the term's working draft (Final, Test
 *  run, Older run), so nobody reads or edits one by mistake; nothing for the working draft. No run number: that sits
 *  behind Details. Review, Results and the Class calendar. */
export function RunStateStamp({ run, term }: { run: Run; term: TermWithHead }) {
  const word = runStampWord(run, term.headRunId);
  return word ? <Stamp tone="ink">{word}</Stamp> : null;
}

export interface Loaded {
  term: TermWithHead;
  run: Run;
  version: VersionWithData;
  dataset: Dataset;
  report: ReportResult | null;
}

/** Renders children only once the run, its dataset and its report are loaded; otherwise the right empty state. */
export function RunGate({
  state,
  children,
}: {
  state: ReturnType<typeof useRunReport>;
  children: (d: Loaded) => ReactNode;
}) {
  const { term } = useApp();
  if (!term)
    return (
      <Empty title="No term yet">
        An admin starts the first term from the Term overview page.
        <ButtonLink href="/" variant="secondary">
          Open Term overview
        </ButtonLink>
      </Empty>
    );
  if (state.error)
    return (
      <Notice
        tone="bad"
        title="Couldn't load this run"
        actions={
          <Button size="sm" onClick={() => window.location.reload()}>
            Try again
          </Button>
        }
      >
        {state.error}
      </Notice>
    );
  if (!state.loading && !state.run)
    return (
      <Empty title={`No run yet for ${term.name}`}>
        Upload the term&apos;s files and build the schedule; the results appear here.
        <ButtonLink href="/run" variant="primary">
          Go to Build
        </ButtonLink>
      </Empty>
    );
  const { run, version, dataset, report } = state;
  // PR 4a.1 review (MAJOR 1): useRunData's dataset is null until the Rooms page's seats are read, so Results, Review
  // (its #fix-room view included) and the Grid never show a room as within its seats from the run's own: they wait,
  // and say why when the seats can't be read (the Dashboard shows "—" then)
  if (run && version && !dataset && state.seats.status === "failed")
    return (
      <Notice
        tone="bad"
        title="Room seats unknown"
        actions={
          <Button size="sm" onClick={state.seats.retry}>
            Try again
          </Button>
        }
      >
        {seatsUnreadable(state.seats.error)}. This page waits for them, so no room is shown as within its seats when it may
        not be.
      </Notice>
    );
  if (!run || !version || !dataset)
    return (
      <div className={styles.loading} role="status" aria-label="Loading the run">
        <div className={styles.skelBlock} />
        <div className={styles.skelBlock} />
        <div className={styles.skelWide} />
        <p className="muted">{run && version ? "Reading the rooms' seats…" : "Loading the run…"}</p>
      </div>
    );
  return (
    <>
      <StaleVersionNotice term={term} run={run} version={version} />
      <OlderRunNotice term={term} run={run} />
      {state.reportError && (
        <Notice
          tone="warn"
          title="Still checking this run"
          actions={
            <Button size="sm" onClick={() => window.location.reload()}>
              Try again
            </Button>
          }
        >
          {state.reportError}
        </Notice>
      )}
      {!report && !state.reportError && (
        <p className="small muted" role="status">
          Checking this run in the background…
        </p>
      )}
      {children({ term, run, version, dataset, report })}
    </>
  );
}

/** The run doc with its latest version: the cached one, or the terms list's head run when that has seen more edits. */
export const latestOf = (term: TermWithHead, run: Run): Run =>
  run.id === term.headRunId && term.headRun && term.headRun.versionCounter > run.versionCounter ? term.headRun : run;

/** Shown on Results, Grid, Review and Exports when the version on screen is not the run's latest: one opened from
 *  History (round 10, V2: any version opens read only, like a git checkout of an older commit) or a tab an edit left
 *  behind. Edits and Mark final need the latest version; Export builds this version's files, each stamped with its
 *  number. */
export function StaleVersionNotice({ term, run, version }: { term: TermWithHead; run: Run; version: Version }) {
  const { setRun } = useApp();
  const head = latestOf(term, run);
  if (version.id === head.headVersionId) return null;
  return (
    <Notice
      tone="warn"
      title={`Viewing version ${version.number} (read only)`}
      actions={
        <Button size="sm" variant="primary" onClick={() => setRun(run.id, head.headVersionId)}>
          Back to current
        </Button>
      }
    >
      The latest version of this run is v{head.versionCounter}. Changes and Mark final are made on it, and its files are
      the ones to send; Export here builds this version&apos;s files, each marked v{version.number}.
    </Notice>
  );
}

/** Round 9 (review): a draft run that is no longer the term's head (a reload kept this tab on it after someone built or
 *  restored a newer one) says so, with the way back; a final or test run has its own stamp and stays put. */
export function OlderRunNotice({ term, run }: { term: TermWithHead; run: Run }) {
  const { setRun } = useApp();
  if (runStampWord(run, term.headRunId) !== "Older run" || !term.headRunId) return null;
  const headRunId = term.headRunId;
  return (
    <Notice
      tone="warn"
      title="This is an older schedule, not the working draft."
      actions={
        <Button size="sm" variant="primary" onClick={() => setRun(headRunId, term.headRun?.headVersionId ?? null)}>
          Open the current schedule
        </Button>
      }
    >
      A newer schedule was built or restored since this one. Changes and files belong on the current schedule.
    </Notice>
  );
}

function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={styles.empty}>
      <CalendarRange size={28} aria-hidden />
      <h2 className="display">{title}</h2>
      <div className={styles.emptyBody}>{children}</div>
    </section>
  );
}

/** Modal reason prompt (native <dialog>: focus moves in, Esc closes). `onConfirm` may throw to keep it open. */
export function ReasonDialog({
  open,
  title,
  children,
  confirmLabel,
  required = true,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  children?: ReactNode;
  confirmLabel: string;
  required?: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const d = ref.current;
    if (open && d && !d.open) d.showModal();
    if (!open && d?.open) d.close();
  }, [open]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onConfirm(reason.trim());
      setReason("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <dialog ref={ref} className={styles.dialog} onClose={onClose} aria-labelledby={titleId}>
      <form onSubmit={submit} className="stack-sm">
        <h2 id={titleId} className={styles.dialogTitle}>
          {title}
        </h2>
        {children}
        <Field
          label={required ? "Reason (required, saved to the audit log)" : "Reason (optional, saved to the audit log)"}
          error={error}
        >
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
            required={required}
            autoFocus
          />
        </Field>
        <div className="cluster">
          <Button className="push" variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={busy || (required && !reason.trim())}>
            {busy ? "Saving…" : confirmLabel}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

export function useProgramFilter(stats: ProgramStat[]): { program: string; setProgram: (p: string) => void; stats: ProgramStat[] } {
  const stored = useSessionValue("programFilter");
  const names = stats.map((p) => p.name);
  const program = resolveProgramFilter(stored, names);
  return {
    program,
    setProgram: (p: string) => setSessionValue("programFilter", p),
    stats,
  };
}

/** One program filter for Review results, Students and the Class calendar: the select and one summary line. Results
 *  adds a Find box (`find`); Students has its own search and the calendar its own student picker. */
export function ProgramBar({
  dataset,
  assignments,
  unplaced,
  find,
}: {
  dataset: Dataset;
  assignments: Assignment[];
  unplaced: Unplaced[];
  /** Opens a student found by ID or name (the Results page's peek). */
  find?: (andrewId: string) => void;
}) {
  const stats = programStats(dataset, assignments, unplaced);
  const { program, setProgram } = useProgramFilter(stats);
  const all = allProgramsStat(stats);
  const current = stats.find((p) => p.name === program) ?? all;
  return (
    <div className={styles.programBar}>
      <div className={styles.programRow}>
        <label className={styles.programPick}>
          <span className="field-label">Program</span>
          <select className="input" value={program} onChange={(e) => setProgram(e.target.value)} aria-label="Program">
            <option value="">{programOptionLabel(all)}</option>
            {stats.map((p) => (
              <option key={p.name} value={p.name}>
                {programOptionLabel(p)}
              </option>
            ))}
          </select>
        </label>
        {find && <FindStudent students={dataset.students} onFound={find} />}
      </div>
      <p className="small muted">
        {current.name} · {programSummary(current)}
      </p>
    </div>
  );
}

/** "Find an ID or name…" with a Find button: resolves an Andrew ID or a name against the term's students. */
export function FindStudent({
  students,
  onFound,
  placeholder = "Find an ID or name…",
}: {
  students: Dataset["students"];
  onFound: (andrewId: string) => void;
  placeholder?: string;
}) {
  const [query, setQuery] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const run = () => {
    if (!query.trim()) return;
    const hit = resolveStudentId(query, students);
    if (!hit) {
      setNote("No student matches that ID or name.");
      return;
    }
    setNote(null);
    onFound(hit);
  };
  return (
    <form
      className={styles.studentSearch}
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        run();
      }}
    >
      <label className={styles.search}>
        <Search size={15} aria-hidden />
        <input
          type="search"
          className="input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={placeholder}
          aria-label="Find student by Andrew ID or name"
        />
      </label>
      <Button type="submit" size="sm" disabled={!query.trim()}>
        Find
      </Button>
      {note && (
        <p className="small muted" role="status">
          {note}
        </p>
      )}
    </form>
  );
}
