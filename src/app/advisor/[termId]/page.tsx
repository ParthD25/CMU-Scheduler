"use client";
// One term as the advisor sees it (brief 4): their programs' students in a Schedule sheet (round 5: the in-app copy of the
// workbook's program sheet), each student's week, live seats, their program workbook (download on only), their change
// requests, their own changes (Can edit) and a question box. Everything comes from /api/advisor/terms/{t}, which the
// server cuts to the advisor's programs; another term or program answers 403 with the advisor's scope. A change by
// anyone in this term reaches the page through the term's live counter (live-watch.ts), refetched through the server.
import { Check, Download, MessageCircle, Search, Send, Square, Undo2 } from "lucide-react";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { AskChanges, Proposals } from "@/components/AskAuto";
import { PageHeader } from "@/components/PageHeader";
import { RuledTable } from "@/components/RuledTable";
import { RunDetails } from "@/components/RunDetails";
import { Button, Chip, Field, Notice, Panel, Stamp, type ChipTone } from "@/components/ui";
import { ADVISOR_QUESTION_MAX, CHANGE_REASON_MAX, CHANGE_REASON_MIN } from "@/lib/advisors";
import { appliedElsewhere, proposalKey, stillApplied, type AppliedMove } from "@/lib/advisor-ask";
import { FILE_OUT_OF_DATE, FINAL_TERM_HELP } from "@/lib/advisor-publish";
import { belowTargetLine, belowTargetText, describeChange, DOWNLOADS_OFF, matchesStudent, scheduleEmptyText, unitsCell, viewUnits, type ChangeTarget, type ScopedSection } from "@/lib/advisor-scope";
import * as api from "@/lib/api";
import { advisorWordsLine } from "@/lib/ask-source";
import { ASK_QUESTION_MIN, askQuestionError, sendsOnKey } from "@/lib/assistant-limits";
import { cutWhole } from "@/lib/choices";
import { plainWords } from "@/lib/event-words";
import { cellAttr, consumeJump, jumpToChange, scrollToCell, watchJump } from "@/lib/glow";
import { LIVE_TOAST_MS, liveToast, markChanged, olderAnswer, ownWrite, unannounced, useChangedCells, viewAfter } from "@/lib/live-text";
import { refetchOnFocus, watchTermLive, type LiveCounter, type LiveDiff } from "@/lib/live-watch";
import { sharedSuffix } from "@/lib/over-max";
import { ACCESS_NOW_READ_ONLY } from "@/lib/permissions";
import { showToast } from "@/lib/toast";
import { when, who } from "@/lib/files";
import { meets } from "@/lib/timetable";
import type { AdvisorAskResult, AdvisorTermView, Assignment, ChangeRequest, ChangeRequestStatus, Student } from "@/lib/types";
import { useAdvisor } from "../AdvisorProvider";
import s from "../advisor.module.css";

const STATUS: Record<ChangeRequestStatus, { tone: ChipTone; word: string }> = {
  pending: { tone: "warn", word: "Waiting for staff" },
  approved: { tone: "ok", word: "Approved" },
  rejected: { tone: "bad", word: "Rejected" },
  withdrawn: { tone: "outline", word: "Withdrawn" },
};

export default function AdvisorTermPage() {
  const params = useParams<{ termId: string }>();
  const termId = typeof params?.termId === "string" ? params.termId : "";
  // the controls' permissions (round 6 §7: both off while the access can't be confirmed)
  const { failure, home, canEdit, canDownload, accessUnconfirmed, preview } = useAdvisor();
  // round 10 (A10): the platform operator's read-only preview names the advisor on the reads it may make (GETs only)
  const as = useMemo(() => (preview ? { previewAdvisor: preview } : undefined), [preview]);
  // The grant as the provider knows it: when it changes (the access row changed), the page reloads, so a term that
  // left the grant answers 403 and its students leave the screen.
  const scope = `${home.programs.join(",")}|${home.terms.map((t) => t.id).join(",")}`;
  const [data, setData] = useState<AdvisorTermView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  // round 9 (QA A11): the schedule's search by Andrew ID or name (here, so a live toast's jump can clear it)
  const [search, setSearch] = useState("");
  const router = useRouter();
  // the live toast's jump (round 6.1): show that student's week and scroll the sheet cell to the middle of the screen
  // (round 9: with the search cleared, so the student's row is on the sheet to scroll to)
  useEffect(
    () =>
      watchJump((j) => {
        setSearch("");
        setSelected(j.student);
        return scrollToCell(j.cell, { find: (sel) => document.querySelector(sel), done: (found) => found && consumeJump(j.seq) });
      }, `/advisor/${encodeURIComponent(termId)}`),
    [termId],
  );
  // `base`: the version the edit dialog opened on. It moves forward only when the page has told the user this student
  // changed (a live note, or a 409 naming who), never silently: the server compares this student's rows against it.
  const [cell, setCell] = useState<{ student: Student; course: string; changedBy?: string; base: string } | null>(null);
  const [liveOff, setLiveOff] = useState(false);
  const [changesTick, setChangesTick] = useState(0);
  // Stable: My changes reloads when this changes, so an inline arrow would reload it (up to 20 reads) on every render.
  const onError = useCallback((e: unknown) => setError(failure(e)), [failure]);

  const load = useCallback(async () => {
    if (!/^[A-Za-z0-9]{1,64}$/.test(termId)) {
      setError("That term link is not valid.");
      return;
    }
    try {
      const next = await api.getAdvisorTerm(termId, as);
      // an answer older than the schedule on screen keeps the screen's schedule (requests and files still refresh)
      setData((d) => viewAfter(d, next, ["requests", "files"]));
      setError(null);
    } catch (e) {
      // This term is outside the grant now (or gone): its students leave the screen, not just get a warning above them.
      if (e instanceof api.ApiError && (e.status === 403 || e.status === 404)) setData(null);
      setError(failure(e));
    }
  }, [termId, failure, as]);

  useEffect(() => {
    let live = true;
    void (async () => {
      if (live) await load();
    })();
    return () => {
      live = false;
    };
  }, [load, scope]);

  // Edit turned off while an edit dialog was open (round 5): the dialog closes and says why.
  const [wasEdit, setWasEdit] = useState(canEdit);
  if (wasEdit !== canEdit) {
    setWasEdit(canEdit);
    if (!canEdit && cell) {
      setCell(null);
      setNote(accessUnconfirmed ? "Can't confirm your access right now; try the change again in a moment." : ACCESS_NOW_READ_ONLY);
    }
  }

  // ---- live updates (round 5 §4): this term's counter, for this advisor's programs only ----
  const shown = useRef<{ data: AdvisorTermView | null; cell: typeof cell }>({ data: null, cell: null });
  useEffect(() => {
    shown.current = { data, cell };
  });
  // Someone else's changes: highlighted and toasted once each; an open dialog on one of those students says who and
  // from then on edits from the new head.
  const tell = useCallback((lc: api.LiveChanges, headVersionId: string | null) => {
    const fresh = unannounced(lc.entries);
    markChanged(fresh);
    const toast = liveToast(fresh, lc.others);
    if (toast) showToast({ tone: "info", ...toast, onClick: fresh[0] ? () => jumpToChange(fresh[0], { advisorTermId: termId }, (p) => router.push(p)) : undefined }, LIVE_TOAST_MS);
    const open = shown.current.cell;
    const hit = open && fresh.find((e) => e.student === open.student.andrewId);
    if (open && hit) setCell({ ...open, changedBy: hit.actor, base: headVersionId ?? open.base });
  }, [termId, router]);
  const onLive = useCallback(
    async (diff: LiveDiff, counter: LiveCounter) => {
      const cur = shown.current.data;
      // round 10 (A7): the FINAL run is on screen while staff revise a newer draft: the draft's edits are not this
      // advisor's to see, so only a request, a final or undo final (diff.other) or another run's change reloads.
      // 2026-11-19 (review of #157): a seats change that came in the same tick as a draft edit is not dropped here;
      // it goes on to the light refetch below.
      if (cur?.run && cur.term.revising && cur.run.status === "final" && counter.headRunId !== cur.run.id && diff.schedule && !diff.seats && !diff.requests && !diff.other) return;
      // 2026-11-19 (review of #143): the same FINAL run on screen and only the room capacities changed (staff saved a
      // room's seats): the light refetch of the run and version on screen, as for the head run below, so its seats left
      // are read with the new seats. The head is the newer draft, so the next test reloaded the full view (requests,
      // files, My changes) for a seats change. An answer for another run (the draft was marked final in the same
      // moment) or a failed read falls to that full view, as before. A draft edit beside the seats change (one merged
      // tick) changes nothing here: only the FINAL run and version on screen are asked for, never the draft.
      if (cur?.run && cur.term.revising && cur.run.status === "final" && counter.headRunId !== cur.run.id && diff.seats && !diff.requests && !diff.other) {
        const onScreen = cur.run;
        const res = await api.getAdvisorTermLive(termId, { run: onScreen.id, version: onScreen.headVersionId, since: onScreen.headVersionId }, as).catch(() => null);
        if (res?.run?.id === onScreen.id) {
          setData((d) => (d && d.run?.id === onScreen.id && !olderAnswer(d.run, res.run) ? { ...d, term: res.term, run: res.run, view: res.view } : d));
          return;
        }
      }
      if (!cur?.run || diff.requests || diff.other || counter.headRunId !== cur.run.id) {
        await load(); // a request decided, final or archive, a new run: the full view (requests and files too)
        setChangesTick((n) => n + 1);
        return;
      }
      // PR 4a.1: only the room capacities changed (staff saved a room's seats): the light refetch of the version on
      // screen, so its seats left are read with the new seats
      if (diff.seats && !diff.schedule && cur.run.headVersionId === counter.headVersionId) {
        try {
          const res = await api.getAdvisorTermLive(termId, { run: cur.run.id, version: cur.run.headVersionId, since: cur.run.headVersionId }, as);
          setData((d) => (d && !olderAnswer(d.run, res.run) ? { ...d, term: res.term, run: res.run, view: res.view } : d));
        } catch (e) {
          setError(failure(e));
        }
        return;
      }
      if (cur.run.headVersionId === counter.headVersionId) return; // our own edit, already on screen
      try {
        const res = await api.getAdvisorTermLive(termId, { run: counter.headRunId, version: counter.headVersionId, since: cur.run.headVersionId }, as);
        if (olderAnswer(shown.current.data?.run, res.run)) {
          // a newer answer already landed (its schedule stays); the changes this one carries are still told, once
          tell({ entries: res.lastChanges.entries, others: 0 }, shown.current.data?.run?.headVersionId ?? null);
          return;
        }
        setData((d) => (d && !olderAnswer(d.run, res.run) ? { ...d, term: res.term, run: res.run, view: res.view } : d));
        tell(res.lastChanges, res.run?.headVersionId ?? null);
        // My changes is not reloaded: someone else's change never changes this advisor's own list
      } catch (e) {
        setError(failure(e));
      }
    },
    [load, termId, failure, tell, as],
  );
  // After this advisor's own write (an edit, a revert, an Ask apply or undo): the light refetch (the new version, cached
  // on the server, and the term: 2 reads) instead of the whole view; the whole view only when the light one can't answer.
  const refreshOwn = useCallback(
    async (r: { runId: string; versionId: string }) => {
      ownWrite(r.versionId); // never announced as someone else's change, whichever refetch carries it
      const cur = shown.current.data;
      try {
        if (!cur?.run || cur.run.id !== r.runId) throw new Error("not the run on screen");
        const res = await api.getAdvisorTermLive(termId, { run: r.runId, version: r.versionId, since: cur.run.headVersionId });
        const head = olderAnswer(shown.current.data?.run, res.run) ? shown.current.data?.run?.headVersionId : res.run?.headVersionId;
        setData((d) => (d && !olderAnswer(d.run, res.run) ? { ...d, term: res.term, run: res.run, view: res.view } : d));
        // someone else's change that landed before ours (the same cell included) is on screen now too: told like a live
        // update; only our own version's entries are left out
        tell({ entries: res.lastChanges.entries.filter((e) => e.versionId !== r.versionId), others: res.lastChanges.others }, head ?? null);
      } catch {
        await load();
      }
      setChangesTick((n) => n + 1);
    },
    [termId, load, tell],
  );
  const programsKey = home.programs.join(",");
  useEffect(() => {
    if (!/^[A-Za-z0-9]{1,64}$/.test(termId)) return;
    let fallback = () => undefined as void;
    const stop = watchTermLive(
      termId,
      programsKey.split(","),
      (diff, counter) => void onLive(diff, counter),
      () => {
        setLiveOff(true);
        fallback = refetchOnFocus(() => void load());
      },
    );
    return () => {
      stop();
      fallback();
    };
  }, [termId, programsKey, onLive, load]);

  if (error && !data) {
    return (
      <>
        <PageHeader title="Term" eyebrow="Advisor view" />
        <Notice tone="bad">{error}</Notice>
      </>
    );
  }
  if (!data) {
    return (
      <>
        <PageHeader title="Term" eyebrow="Advisor view" />
        <p className="muted" role="status">
          Loading…
        </p>
      </>
    );
  }

  const { term, run, view, requests, files } = data;
  const student = view?.students.find((x) => x.andrewId === selected) ?? null;
  // round 10 (A7): not while staff revise a newer draft of the FINAL run on screen (requests stay on)
  const editable = canEdit && term.status === "open" && !term.revising;
  return (
    <>
      <PageHeader
        title={term.name}
        eyebrow={`Advisor view · ${term.programs.join(" + ") || "your programs"}`}
        stamps={run?.status === "final" ? <Stamp tone="red">FINAL</Stamp> : undefined}
      >
        {run?.status === "final" && term.revising
          ? "This is the final schedule. Staff are working on a revision of it, which you'll see once it is final; meanwhile, click a cell to ask for a change, which staff approve or reject."
          : run?.status === "final"
            ? FINAL_TERM_HELP
            : canEdit
              ? "This is the current draft. Your access can edit: click a cell to change a section; each change is saved as its own version, and you can revert it under My changes."
              : "This is the current draft. It can still change; click a cell to ask for a change, which staff approve or reject."}
      </PageHeader>
      {/* round 9 (production label rule): the run and version numbers are for tracing a problem, behind Details; "Draft"
          is said once, by the workbook's download (ProgramFiles) */}
      {run && (
        <RunDetails>
          Run {run.number} · version {run.versionNumber}
        </RunDetails>
      )}
      <div aria-live="polite" className="stack-sm">
        {liveOff && (
          <p className="small muted" role="status">
            Live updates are off; refresh to see others&apos; changes.
          </p>
        )}
        {error && <Notice tone="bad">{error}</Notice>}
        {note && <Notice tone="ok">{note}</Notice>}
        {/* PR 4a.1: the rooms' seats could not be read, so no seat count is shown (never the build's own numbers) */}
        {view?.seatsUnknown && <Notice tone="warn">Seats unknown: the rooms&apos; seats could not be read just now. Seats left show as —; refresh to try again.</Notice>}
      </div>
      {view && view.missingPrograms.length > 0 && (
        <Notice tone="warn">
          {view.missingPrograms.join(", ")} {view.missingPrograms.length === 1 ? "is" : "are"} not in {term.name}&apos;s files (renamed or removed).
          Ask the program office to check your access.
        </Notice>
      )}

      {canDownload ? (
        <ProgramFiles termId={term.id} files={files} />
      ) : preview ? null : (
        // round 9 (QA A10): why there is no download button (not while the access can't be confirmed: that pause is
        // said by the shell, and downloads may well be on)
        !accessUnconfirmed && (
          <p className="small muted" data-downloads-off>
            {DOWNLOADS_OFF}
          </p>
        )
      )}

      {!view || !run ? (
        <Panel title="Schedule">
          <p className="small">{term.name} has no schedule yet. Staff build it; check back later.</p>
        </Panel>
      ) : (
        <>
          <ScheduleSheet
            view={view}
            requests={requests}
            selected={selected}
            search={search}
            onSearch={setSearch}
            onStudent={setSelected}
            onCell={(st, course) => (preview ? undefined : setCell({ student: st, course, base: run.headVersionId }))}
          />
          {student && <StudentSchedule key={student.andrewId} student={student} view={view} />}
        </>
      )}

      {canEdit && view && (
        <MyChanges
          termId={term.id}
          tick={changesTick}
          onReverted={async (msg, r) => {
            setNote(msg);
            await refreshOwn(r);
          }}
          onError={onError}
        />
      )}

      <YourRequests
        requests={requests}
        termId={term.id}
        readOnly={!!preview}
        onChanged={async (msg) => {
          setNote(msg);
          await load();
        }}
        onError={onError}
      />

      {view && (
        <Panel flush title="Sections your students can use" eyebrow="Seats taken include students of other programs (counted, never named)">
          <details className={s.details}>
            <summary className="small">Show {view.sections.length} sections</summary>
            <SectionsTable sections={view.sections} />
          </details>
        </Panel>
      )}

      {/* round 10 (A10): no Ask in a preview (a question is a write: recorded, counted, remembered) */}
      {!preview && (
        <AskBox
          termId={term.id}
          programs={term.programs}
          termName={term.name}
          canEdit={editable}
          baseVersionId={run?.headVersionId ?? null}
          shown={run && view ? { runId: run.id, versionNumber: run.versionNumber, assignments: view.assignments } : null}
          onChanged={refreshOwn}
        />
      )}

      {cell && run && (
        editable ? (
          <EditDialog
            key={`${cell.student.andrewId}-${cell.course}`}
            termId={term.id}
            baseVersionId={cell.base}
            student={cell.student}
            course={cell.course}
            changedBy={cell.changedBy ?? null}
            onStale={async () => {
              // the server said this student changed (and who): show the latest, and edit from it from now on
              try {
                const fresh = await api.getAdvisorTerm(termId);
                // never behind the schedule already on screen (a newer live answer may have landed meanwhile)
                const head = viewAfter(shown.current.data, fresh, []).run?.headVersionId;
                setData((d) => viewAfter(d, fresh, ["requests", "files"]));
                setCell((c) => (c ? { ...c, base: head ?? c.base } : c));
              } catch (e) {
                setError(failure(e));
              }
            }}
            onClose={() => setCell(null)}
            onDone={async (r) => {
              setCell(null);
              markChanged([r.change]);
              // round 9 (production label rule): no version number in the note (it stays under My changes' row)
              setNote(`Saved: ${r.change.student} ${describeChange({ course: r.change.course, from: r.change.from, toCourse: r.change.toCourse, to: r.change.to ?? "" })}. Revert it under My changes.`);
              await refreshOwn(r);
            }}
          />
        ) : (
          <RequestDialog
            termId={term.id}
            runId={run.id}
            versionId={run.headVersionId}
            student={cell.student}
            course={cell.course}
            onClose={() => setCell(null)}
            onDone={async (req) => {
              setCell(null);
              setNote(`Request sent: ${req.student} ${describeChange(req)}. Staff will approve or reject it; the status shows below.`);
              await load();
            }}
          />
        )
      )}
    </>
  );
}

/**
 * The in-app workbook (round 5 §3): the advisor workbook's program sheet, one row per student and one column per course,
 * each cell the section (or "needs attention"). It is the one way in: a cell opens the change (Can edit) or the request
 * (Read only); the Andrew ID shows that student's week. Cells someone just changed glow for a few seconds.
 */
function ScheduleSheet({
  view,
  requests,
  selected,
  search,
  onSearch,
  onStudent,
  onCell,
}: {
  view: NonNullable<AdvisorTermView["view"]>;
  requests: ChangeRequest[];
  selected: string | null;
  /** Round 9 (QA A11): the search by Andrew ID or name, and its setter. */
  search: string;
  onSearch: (q: string) => void;
  onStudent: (id: string) => void;
  onCell: (student: Student, course: string) => void;
}) {
  const { isChanged } = useChangedCells();
  const courses = useMemo(() => [...new Set([...view.assignments.map((a) => a[1]), ...view.unplaced.map((u) => u[1])])].sort(), [view]);
  // round 9: units against the program's core unit target (units.ts, one formula), and "Show only these"
  const units = useMemo(() => viewUnits(view), [view]);
  const [onlyBelow, setOnlyBelow] = useState(false);
  const below = units.below.length;
  const belowIds = useMemo(() => new Set(units.below.map((u) => u.andrewId)), [units]);
  const q = search.trim();
  const rows = view.students.filter((st) => (!onlyBelow || !below || belowIds.has(st.andrewId)) && matchesStudent(st, q));
  // the title says what the rows are: all, or "N of M" with each filter that cuts them
  const cuts = [onlyBelow && below ? "below the unit target" : "", q ? `matching “${q}”` : ""].filter(Boolean);
  const cellOf = useMemo(() => {
    const m = new Map<string, { section: string | null; locked: boolean; reason: string }>();
    for (const a of view.assignments) m.set(`${a[0]}\u0000${a[1]}`, { section: a[2], locked: a[3], reason: "" });
    for (const u of view.unplaced) m.set(`${u[0]}\u0000${u[1]}`, { section: null, locked: false, reason: u[2] });
    return m;
  }, [view]);
  const pending = (id: string, course: string) => requests.find((r) => r.status === "pending" && r.student === id && r.course === course);
  return (
    <>
      {below > 0 && (
        <Notice
          tone="warn"
          actions={
            <Button size="sm" variant="ghost" aria-pressed={onlyBelow} onClick={() => setOnlyBelow((v) => !v)}>
              {onlyBelow ? "Show all students" : "Show only these"}
            </Button>
          }
        >
          {belowTargetLine(below)} (units placed plus units from exemptions, against the program&apos;s target).
        </Notice>
      )}
      <Panel
        flush
        title={cuts.length ? `Schedule (${rows.length} of ${view.students.length} students, ${cuts.join(", ")})` : `Schedule (${view.students.length} students)`}
        eyebrow="The program sheet of your workbook · click a cell"
        actions={
          <label className={s.search}>
            <Search size={15} aria-hidden />
            <input
              type="search"
              className="input"
              placeholder="Search ID or name…"
              aria-label="Search the schedule by Andrew ID or name"
              value={search}
              onChange={(e) => onSearch(e.target.value)}
            />
          </label>
        }
      >
        <RuledTable
          caption="Schedule: one row per student, one column per course"
          rows={rows}
          rowKey={(r) => r.andrewId}
          tight
          maxHeight={620}
          rowClassName={(r) => (isChanged(r.andrewId) ? "live-changed" : undefined)}
          empty={scheduleEmptyText(view.students, q, onlyBelow && below > 0)}
          columns={[
            {
              key: "id",
              header: "Andrew ID",
              mono: true,
              render: (r) => (
                <button type="button" className="link mono" data-changed-row={r.andrewId} aria-pressed={selected === r.andrewId} onClick={() => onStudent(r.andrewId)}>
                  {r.andrewId}
                </button>
              ),
            },
            { key: "name", header: "Name", render: (r) => r.name || "—" },
            { key: "program", header: "Program", render: (r) => r.program },
            {
              key: "units",
              header: units.hasTargets ? "Units / target" : "Units",
              render: (r: Student) => {
                const u = units.byStudent.get(r.andrewId);
                if (!u) return <span className="muted">—</span>;
                const short = belowTargetText(u);
                return (
                  <span title={`${u.units} placed${u.freed ? ` + ${u.freed} from exemptions` : ""}${u.target ? ` · target ${u.target}` : " · no target on file"}`}>
                    <span className="mono">{unitsCell(u)}</span>
                    {short && (
                      <>
                        {" "}
                        <Chip tone="bad">{short}</Chip>
                      </>
                    )}
                  </span>
                );
              },
            },
            ...courses.map((course) => ({
              key: course,
              header: <span className="mono">{course}</span>,
              render: (r: Student) => {
                const c = cellOf.get(`${r.andrewId}\u0000${course}`);
                if (!c) return <span className="muted">·</span>;
                const req = pending(r.andrewId, course);
                const label = c.section ? c.section.split(" ").slice(1).join(" ") || c.section : "needs attention";
                return (
                  <button
                    type="button"
                    className={`link mono${isChanged(r.andrewId, course) ? " live-changed" : ""}`}
                    data-changed-cell={cellAttr(r.andrewId, course)}
                    title={c.section ? `${c.section}${c.locked ? " · locked" : ""}` : `Not placed${c.reason ? ` (${c.reason})` : ""}`}
                    aria-label={`${r.andrewId} ${course}: ${c.section ?? "not placed"}. Change or request a change`}
                    onClick={() => onCell(r, course)}
                  >
                    <span className={c.section ? undefined : "tone-bad"}>{label}</span>
                    {c.locked && <span className="tiny muted"> ·L</span>}
                    {req && <span className="tiny tone-warn"> → {describeChange(req).split("→ ")[1]}?</span>}
                  </button>
                );
              },
            })),
          ]}
        />
      </Panel>
    </>
  );
}

function ProgramFiles({ termId, files }: { termId: string; files: AdvisorTermView["files"] }) {
  const { failure } = useAdvisor();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const programs = Object.keys(files).sort();
  if (!programs.length) return null;
  const download = async (program: string, filename: string) => {
    setBusy(program);
    setError(null);
    try {
      await api.downloadAuthenticated(api.advisorFilePath(termId, program), filename);
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Panel title="Program workbook" eyebrow="The advisor file staff produced for your program">
      <div className="stack-sm">
        {error && <Notice tone="bad">{error}</Notice>}
        {programs.map((p) => {
          const f = files[p];
          return (
            <div key={p} className="cluster">
              <strong>{p}</strong>
              {f ? (
                <>
                  <Button size="sm" icon={Download} disabled={busy === p} onClick={() => void download(p, f.filename)}>
                    {busy === p ? "Downloading…" : "Download workbook"}
                  </Button>
                  <span className="tiny muted">
                    {/* round 9 (production label rule): the page's one "Draft", by the download */}
                    {f.final ? "Final · " : "Draft · "}
                    {when(f.createdAt)}
                  </span>
                  {/* round 10 (A9): an approved request changed the FINAL schedule after this copy was made */}
                  {f.outOfDate && <Chip tone="warn">{FILE_OUT_OF_DATE}</Chip>}
                </>
              ) : (
                <span className="small muted">No workbook yet; staff produce it when they build or export the schedule.</span>
              )}
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

function sectionTimes(sections: readonly ScopedSection[], key: string) {
  const sec = sections.find((x) => x.key === key);
  return sec ? meets(sec).join(", ") : "";
}

/** One student's week, read only (the sheet cell is where a change starts). A course someone just changed glows. */
function StudentSchedule({ student, view }: { student: Student; view: NonNullable<AdvisorTermView["view"]> }) {
  const { isChanged } = useChangedCells();
  const placed = view.assignments.filter((a) => a[0] === student.andrewId).sort((a, b) => a[1].localeCompare(b[1]));
  const open = view.unplaced.filter((u) => u[0] === student.andrewId);
  const exempt = view.exemptions[student.andrewId] ?? [];
  const rows = [
    ...placed.map((a) => ({ course: a[1], section: a[2] as string | null, locked: a[3], reason: "" })),
    ...open.map((u) => ({ course: u[1], section: null as string | null, locked: false, reason: u[2] })),
  ];
  return (
    <Panel title={`${student.andrewId}${student.name ? ` · ${student.name}` : ""}`} eyebrow={`${student.program} · week`}>
      <div className="stack-sm">
        <RuledTable
          caption={`Schedule of ${student.andrewId}`}
          rows={rows}
          rowKey={(r) => r.course}
          tight
          rowClassName={(r) => (isChanged(student.andrewId, r.course) ? "live-changed" : undefined)}
          empty="No courses in this schedule."
          columns={[
            { key: "course", header: "Course", mono: true, render: (r) => <span data-changed-cell={cellAttr(student.andrewId, r.course)}>{r.course}</span> },
            {
              key: "section",
              header: "Section",
              render: (r) =>
                r.section ? (
                  <span>
                    <span className="mono">{r.section}</span>
                    {r.locked && <span className="tiny muted"> · locked</span>}
                    <span className="tiny muted" style={{ display: "block" }}>
                      {sectionTimes(view.sections, r.section)}
                    </span>
                  </span>
                ) : (
                  <span className="tone-bad small">Not placed{r.reason ? ` (${r.reason})` : ""}</span>
                ),
            },
          ]}
        />
        {exempt.length > 0 && <p className="small muted">Exempt: {exempt.join(", ")}</p>}
      </div>
    </Panel>
  );
}

const VERDICT: Record<ChangeTarget["verdict"], string> = {
  ok: "",
  current: "current section",
  conflict: "time conflict",
  full: "full",
};

function RequestDialog({
  termId,
  runId,
  versionId,
  student,
  course,
  onClose,
  onDone,
}: {
  termId: string;
  runId: string;
  versionId: string;
  student: Student;
  course: string;
  onClose: () => void;
  onDone: (req: ChangeRequest) => Promise<void>;
}) {
  const { failure } = useAdvisor();
  const ref = useRef<HTMLDialogElement>(null);
  const [targets, setTargets] = useState<ChangeTarget[] | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [to, setTo] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    let live = true;
    api.advisorTargets(termId, { student: student.andrewId, course }).then(
      (r) => {
        if (!live) return;
        setTargets(r.targets);
        setCurrent(r.current);
      },
      (e) => live && setError(failure(e)),
    );
    return () => {
      live = false;
    };
  }, [termId, student.andrewId, course, failure]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!to || reason.trim().length < CHANGE_REASON_MIN) return;
    setBusy(true);
    setError(null);
    try {
      const { request } = await api.createChangeRequest(termId, { student: student.andrewId, course, to, reason: reason.trim(), runId, versionId });
      await onDone(request);
    } catch (err) {
      setError(failure(err));
    } finally {
      setBusy(false);
    }
  };

  const others = (targets ?? []).filter((t) => t.course !== course);
  return (
    <dialog ref={ref} className={s.dialog} onClose={onClose} aria-labelledby="request-title">
      <form className="stack-sm" onSubmit={submit}>
        <h2 id="request-title" className={s.dialogTitle}>
          Request a change · {student.andrewId} · {course}
        </h2>
        <p className="small muted">
          Now: {current ? <span className="mono">{current}</span> : "not placed"}. Pick a section of {course}
          {others.length ? " or of an alternative the schedule allows" : ""}. Seats are live; a full section or one that clashes
          with this student&apos;s week can&apos;t be asked for. Staff approve or reject the request.
        </p>
        {error && <Notice tone="bad">{error}</Notice>}
        {!targets ? (
          <p className="small muted" role="status">
            Checking seats…
          </p>
        ) : !targets.length ? (
          <Notice tone="info">No other section of {course} this term.</Notice>
        ) : (
          <TargetOptions targets={targets} to={to} setTo={setTo} />
        )}
        <Field label="Why (required)" hint={`${CHANGE_REASON_MIN}–${CHANGE_REASON_MAX} characters. Staff see this with the request. Don't include personal details.`}>
          <textarea rows={3} maxLength={CHANGE_REASON_MAX} required value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <div className="cluster">
          <Button type="button" className="push" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" icon={Send} disabled={busy || !to || reason.trim().length < CHANGE_REASON_MIN}>
            {busy ? "Sending…" : "Send request"}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

/**
 * A Can-edit advisor's change (round 5 §3): the same section picker as a request (live seats, conflicts, the engine's
 * alternatives), a reason, and Save, which applies at once as its own version. If someone else changes this student
 * while the dialog is open, it says so and checks the seats again.
 */
function EditDialog({
  termId,
  baseVersionId,
  student,
  course,
  changedBy,
  onStale,
  onClose,
  onDone,
}: {
  termId: string;
  /** The version the dialog edits from (it moves only after the user has been told this student changed). */
  baseVersionId: string;
  student: Student;
  course: string;
  /** Someone else changed this student while the dialog was open (a live update). */
  changedBy: string | null;
  /** The server refused because this student changed since `baseVersionId` (the 409 names who). */
  onStale: () => Promise<void>;
  onClose: () => void;
  onDone: (r: api.EditResult) => Promise<void>;
}) {
  const { failure } = useAdvisor();
  const ref = useRef<HTMLDialogElement>(null);
  const [targets, setTargets] = useState<ChangeTarget[] | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [to, setTo] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    let live = true;
    // again after a change by someone else (changedBy): the seats and the current section may have moved
    api.advisorTargets(termId, { student: student.andrewId, course }).then(
      (r) => {
        if (!live) return;
        setTargets(r.targets);
        setCurrent(r.current);
        setTo((t) => (r.targets.some((x) => x.key === t && x.verdict === "ok") ? t : ""));
      },
      (e) => live && setError(failure(e)),
    );
    return () => {
      live = false;
    };
  }, [termId, student.andrewId, course, failure, changedBy, baseVersionId]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!to || reason.trim().length < CHANGE_REASON_MIN) return;
    setBusy(true);
    setError(null);
    try {
      await onDone(await api.advisorEdit(termId, { student: student.andrewId, course, to, reason: reason.trim(), baseVersionId }));
    } catch (err) {
      setError(failure(err));
      if (err instanceof api.ApiError && err.status === 409 && err.message.startsWith("The schedule just changed")) await onStale();
    } finally {
      setBusy(false);
    }
  };

  const others = (targets ?? []).filter((t) => t.course !== course);
  return (
    <dialog ref={ref} className={s.dialog} onClose={onClose} aria-labelledby="edit-title">
      <form className="stack-sm" onSubmit={submit}>
        <h2 id="edit-title" className={s.dialogTitle}>
          Change · {student.andrewId} · {course}
        </h2>
        {changedBy && <Notice tone="warn">Changed by {changedBy} while you were editing. The seats below are checked again.</Notice>}
        <p className="small muted">
          Now: {current ? <span className="mono">{current}</span> : "not placed"}. Pick a section of {course}
          {others.length ? " or of an alternative the schedule allows" : ""}. Seats are live; a full section or one that clashes
          with this student&apos;s week can&apos;t be picked. Save applies it at once as its own version (you can revert it).
        </p>
        {error && <Notice tone="bad">{error}</Notice>}
        {!targets ? (
          <p className="small muted" role="status">
            Checking seats…
          </p>
        ) : !targets.length ? (
          <Notice tone="info">No other section of {course} this term.</Notice>
        ) : (
          <TargetOptions targets={targets} to={to} setTo={setTo} />
        )}
        <Field label="Why (required)" hint={`${CHANGE_REASON_MIN}–${CHANGE_REASON_MAX} characters. Recorded with the change; staff see it in History. Don't include personal details.`}>
          <textarea rows={3} maxLength={CHANGE_REASON_MAX} required value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <div className="cluster">
          <Button type="button" className="push" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" icon={Check} disabled={busy || !to || reason.trim().length < CHANGE_REASON_MIN}>
            {busy ? "Saving…" : "Save"}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

/** The section picker both dialogs share: live seats, a verdict per section, blocked ones listed with why. */
function TargetOptions({ targets, to, setTo }: { targets: ChangeTarget[]; to: string; setTo: (k: string) => void }) {
  return (
    <fieldset className={s.options}>
      <legend className="sr-only">Section</legend>
      {targets.map((t) => {
        const blocked = t.verdict !== "ok";
        return (
          <label key={t.key} className={s.option} data-blocked={blocked || undefined} data-picked={to === t.key || undefined}>
            <input type="radio" name="to" value={t.key} disabled={blocked} checked={to === t.key} onChange={() => setTo(t.key)} />
            <span className={s.optionMain}>
              <span className="mono strong">{t.key}</span>
              <span className="tiny muted">{t.times.join(", ")} · mini {t.mini}</span>
            </span>
            <span className={s.optionSeats}>
              {t.capacity ? `${t.load} / ${t.capacity}` : `${t.load} / no max`}
              {t.seatsLeft !== null && t.verdict !== "current" && <span className="tiny muted"> · {Math.max(0, t.seatsLeft)} left</span>}
              {t.sharedWith.length > 0 && <span className="tiny muted">{sharedSuffix(t.sharedWith)}</span>}
            </span>
            {blocked && (
              <span className="tiny tone-bad">
                {VERDICT[t.verdict]}
                {t.verdict === "conflict" && t.conflictsWith.length ? ` with ${t.conflictsWith.join(", ")}` : ""}
              </span>
            )}
          </label>
        );
      })}
    </fieldset>
  );
}

/** "My changes" (round 5 §3): this advisor's own changes in this term, newest first, each revertible in one click.
 *  Not a log: never anyone else's change. */
function MyChanges({
  termId,
  tick,
  onReverted,
  onError,
}: {
  termId: string;
  tick: number;
  onReverted: (msg: string, r: api.EditResult) => Promise<void>;
  onError: (e: unknown) => void;
}) {
  const [changes, setChanges] = useState<api.OwnChange[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api.advisorChanges(termId).then(
      (r) => live && setChanges(r.changes),
      (e) => live && onError(e),
    );
    return () => {
      live = false;
    };
  }, [termId, tick, onError]);
  const text = (c: api.OwnChange) => {
    const ch = c.change;
    if (!ch) return plainWords(c.kind); // round 9 (production label rule): "Undo", never a raw kind id
    const courseCode = ch.alsoDrop ?? ch.course;
    return `${ch.student} ${describeChange({ course: courseCode, from: ch.alsoDrop ? (ch.alsoFrom ?? null) : ch.from, toCourse: ch.course, to: ch.to ?? "—" })}`;
  };
  const revert = async (c: api.OwnChange) => {
    setBusy(c.id);
    try {
      const r = await api.advisorRevert(termId, c.id);
      markChanged([r.change]);
      // round 9 (production label rule): the change in words, not its version numbers
      await onReverted(`Reverted your change: ${text(c)}.`, r);
    } catch (e) {
      onError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <Panel flush title={`My changes (${changes?.length ?? 0})`} eyebrow="Your own changes in this term, newest first · staff can also undo each one">
      <RuledTable
        caption="My changes"
        rows={changes ?? []}
        rowKey={(r) => r.id}
        maxHeight={360}
        empty={changes ? "You haven't changed anything in this term." : "Loading…"}
        columns={[
          // round 9 (production label rule): no Version column; the number stays in the change's tooltip for tracing
          { key: "when", header: "When", mono: true, render: (r) => when(r.createdAt) },
          { key: "change", header: "Change", mono: true, render: (r) => <span title={`Version ${r.number}`}>{text(r)}</span> },
          { key: "via", header: "From", render: (r) => (r.via === "ask" ? "Ask" : r.kind === "undo" ? "Revert" : "You") },
          {
            key: "act",
            header: <span className="sr-only">Revert</span>,
            render: (r) =>
              r.revertible ? (
                <Button size="sm" variant="ghost" icon={Undo2} disabled={busy === r.id} onClick={() => void revert(r)}>
                  {busy === r.id ? "Reverting…" : "Revert"}
                </Button>
              ) : null,
          },
        ]}
      />
    </Panel>
  );
}

function YourRequests({
  requests,
  termId,
  readOnly = false,
  onChanged,
  onError,
}: {
  requests: ChangeRequest[];
  termId: string;
  /** Round 10 (A10): the operator's preview: no Withdraw. */
  readOnly?: boolean;
  onChanged: (msg: string) => Promise<void>;
  onError: (e: unknown) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const withdraw = async (r: ChangeRequest) => {
    setBusy(r.id);
    try {
      await api.withdrawChangeRequest(termId, r.id);
      await onChanged(`Request withdrawn: ${r.student} ${describeChange(r)}.`);
    } catch (e) {
      onError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <Panel flush title={`Your requests (${requests.length})`} eyebrow="Newest first · staff approve or reject each one">
      <RuledTable
        caption="Your change requests"
        rows={requests}
        rowKey={(r) => r.id}
        maxHeight={420}
        empty="You haven't asked for a change in this term."
        columns={[
          { key: "when", header: "When", mono: true, render: (r) => when(r.createdAt) },
          { key: "student", header: "Student", mono: true, render: (r) => r.student },
          { key: "change", header: "Change", mono: true, render: (r) => describeChange(r) },
          { key: "reason", header: "Your reason", render: (r) => r.reason },
          {
            key: "status",
            header: "Status",
            render: (r) => (
              <span className="stack-sm">
                <Chip tone={STATUS[r.status].tone}>{STATUS[r.status].word}</Chip>
                {r.decidedBy && (
                  <span className="tiny muted">
                    {who(r.decidedBy)} · {when(r.decidedAt)}
                    {r.decisionNote ? ` · “${r.decisionNote}”` : ""}
                  </span>
                )}
              </span>
            ),
          },
          {
            key: "act",
            header: <span className="sr-only">Withdraw</span>,
            render: (r) =>
              r.status === "pending" && !readOnly ? (
                <Button size="sm" variant="ghost" icon={Undo2} disabled={busy === r.id} onClick={() => void withdraw(r)}>
                  Withdraw
                </Button>
              ) : null,
          },
        ]}
      />
    </Panel>
  );
}

function SectionsTable({ sections }: { sections: ScopedSection[] }) {
  const rows = useMemo(() => [...sections].sort((a, b) => a.key.localeCompare(b.key)), [sections]);
  return (
    <RuledTable
      caption="Sections and seats"
      rows={rows}
      rowKey={(r) => r.key}
      tight
      maxHeight={420}
      columns={[
        { key: "key", header: "Section", mono: true, render: (r) => r.key },
        { key: "title", header: "Title", render: (r) => r.title },
        { key: "times", header: "Times", render: (r) => meets(r).join(", ") },
        { key: "mini", header: "Mini", render: (r) => r.mini },
        { key: "seats", header: "Seats taken", num: true, render: (r) => (r.capacity ? `${r.load} / ${r.capacity}` : `${r.load} / —`) },
        {
          key: "left",
          header: "Left",
          num: true,
          render: (r) => (r.seatsLeft === null ? "—" : r.seatsLeft <= 0 ? <span className="tone-bad strong">{r.seatsLeft < 0 ? `${-r.seatsLeft} over` : "full"}</span> : r.seatsLeft),
        },
      ]}
    />
  );
}

/** Round 9 (QA A6): how the question box sends, said under it. */
const ASK_KEYS = "Enter sends; Shift+Enter starts a new line.";

/** Round 10 (A11): what the Ask box says after its Stop. */
const ASK_STOPPED = "Stopped. No answer is shown; the question may still count toward your hourly limit.";

function AskBox({
  termId,
  programs,
  termName,
  canEdit,
  baseVersionId,
  shown,
  onChanged,
}: {
  termId: string;
  programs: string[];
  termName: string;
  /** Can edit and the term is open: the Auto toggle shows (round 5 §6b). */
  canEdit: boolean;
  baseVersionId: string | null;
  /** Round 9 review: the schedule on screen (run, head version number, rows), to tell which applied moves still hold. */
  shown: { runId: string; versionNumber: number; assignments: Assignment[] } | null;
  /** A change or its undo was saved (the new version): the page refreshes. */
  onChanged: (r: api.EditResult) => Promise<void>;
}) {
  const { failure } = useAdvisor();
  const [question, setQuestion] = useState("");
  const [auto, setAuto] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // round 10 (A11): the question in flight, so Stop (or leaving the page) cuts it off; the server ends its model call
  // with the request (F4)
  const inFlight = useRef<AbortController | null>(null);
  useEffect(() => () => inFlight.current?.abort(), []);
  // round 9 review: each answer's id is when it was asked on the page's clock (below): a stable React key (asking the
  // same text twice never hands the new answer the old one's Applied and Undo) and the order against each Apply
  const [answers, setAnswers] = useState<{ id: number; q: string; a: AdvisorAskResult }[]>([]);
  const clock = useRef(0);
  const [tick, setTick] = useState(0);
  // round 6 §3.1: each applied proposal's cited rows, by the version it made, so an undo (here or under Ask changes)
  // sends them with the revert for the activity record
  const cited = useRef(new Map<string, string[]>());
  // round 9 (QA A7): the moves applied from any answer on this page, by "student course": the same move elsewhere (an
  // earlier answer, or a repeat) and any other move of that course turn their Apply off until the change is undone.
  // Round 9 review: only for answers asked before the Apply, and only while the change is still on the schedule on
  // screen (stillApplied), so an undo under My changes, by staff or by a new build turns them back on too
  const [applied, setApplied] = useState<ReadonlyMap<string, AppliedMove>>(new Map());
  const inEffect = stillApplied(applied, shown);
  const markApplied = (p: { student: string; course: string; from: string | null; to: string }, r: { runId: string; versionId: string; versionNumber: number }) => {
    const move: AppliedMove = { key: proposalKey(p), student: p.student, to: p.to, runId: r.runId, versionId: r.versionId, versionNumber: r.versionNumber, at: ++clock.current };
    setApplied((m) => new Map(m).set(`${p.student} ${p.course}`, move));
  };
  const forgetApplied = (versionId: string) => setApplied((m) => new Map([...m].filter(([, v]) => v.versionId !== versionId)));
  const send = async (q: string) => {
    if (busy) return;
    // round 9 (QA A6): empty or under 3 characters never reaches the server (nor its hourly count); the server refuses
    // the same before counting
    const tooShort = askQuestionError(q, ADVISOR_QUESTION_MAX);
    if (tooShort) {
      setError(tooShort);
      return;
    }
    setBusy(true);
    setError(null);
    const id = ++clock.current; // asked now: an Apply that lands after this still holds this answer's stale moves back
    const stop = new AbortController();
    inFlight.current = stop;
    try {
      const a = await api.advisorAsk(termId, q, canEdit && auto, { signal: stop.signal });
      setAnswers((prev) => [{ id, q, a }, ...prev].slice(0, 10));
      setQuestion("");
    } catch (err) {
      // round 10 (A11): a Stop is the advisor's own choice, said in its own words (the question stays in the box)
      setError(api.stopped(err) ? ASK_STOPPED : failure(err));
    } finally {
      if (inFlight.current === stop) inFlight.current = null;
      setBusy(false);
    }
  };
  const ask = (e: FormEvent) => {
    e.preventDefault();
    void send(question.trim());
  };
  // round 9 (QA A6): Enter sends, Shift+Enter is a new line, Tab moves on, and an Enter that confirms an input method's
  // composition (isComposing / keyCode 229) is left to it
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!sendsOnKey({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) return;
    e.preventDefault();
    void send(question.trim());
  };
  const loadAskChanges = useCallback(async () => (await api.advisorChanges(termId, "ask")).changes, [termId]);
  return (
    <Panel title="Ask about your students" eyebrow={`Answers come only from ${programs.join(" + ") || "your programs"} in ${termName} · recorded`}>
      <form className="stack-sm" onSubmit={ask}>
        <Field
          label="Question"
          hint={`${
            canEdit && auto
              ? "Auto is on: ask for a change, e.g. move x00000001 95-703 to B · move x00000003 to a different section of 95-703 · put x00000004 in 95-891 A · fix the time conflict for x00000001. Each proposal has its own Apply."
              : "For example: schedule x00000001 · sections 95-703 · who is in 95-703 A · needs attention · full · conflicts · summary."
          } ${ASK_KEYS}`}
        >
          <textarea
            rows={2}
            maxLength={ADVISOR_QUESTION_MAX}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={onKey}
          />
        </Field>
        <div className="cluster">
          <Button type="submit" icon={MessageCircle} disabled={busy || question.trim().length < ASK_QUESTION_MIN}>
            {busy ? "Looking…" : "Ask"}
          </Button>
          {busy && (
            <Button type="button" variant="ghost" icon={Square} onClick={() => inFlight.current?.abort()}>
              Stop
            </Button>
          )}
          {canEdit && (
            <label className="small cluster" style={{ gap: 6 }}>
              <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
              Auto: propose changes (you apply each one)
            </label>
          )}
        </div>
      </form>
      {error && <Notice tone="bad">{error}</Notice>}
      {canEdit && (
        <AskChanges
          load={loadAskChanges}
          tick={tick}
          revert={async (versionId) => {
            await onChanged(await api.advisorRevert(termId, versionId, cited.current.get(versionId)));
            forgetApplied(versionId);
          }}
        />
      )}
      {answers.map(({ id, q, a }) => (
        <div key={id} className={s.answer}>
          <p className="small strong">{q}</p>
          {a.refused && <Chip tone="warn">Outside what I can answer</Chip>}
          <pre className={s.answerText}>{a.answer}</pre>
          {/* round 9 (review of round 8): an answer the model wrote says so, in staff Ask's words; the rows it names were
              checked to be the advisor's own, its numbers were not. An answer built from the schedule keeps "From:" */}
          {advisorWordsLine(a) && <p className="tiny muted">{advisorWordsLine(a)}</p>}
          {a.citations.length > 0 && !a.proposals?.length && (
            <p className="tiny muted mono">
              {advisorWordsLine(a) ? "Rows it names: " : "From: "}
              {a.citations.slice(0, 12).join(" · ")}
              {a.citations.length > 12 ? " · …" : ""}
            </p>
          )}
          {a.proposals && baseVersionId && (
            <Proposals
              proposals={a.proposals}
              canApply={canEdit}
              blockedBy={(p) => appliedElsewhere(p, id, inEffect)}
              onApplied={markApplied}
              onUndone={(p) => setApplied((m) => new Map([...m].filter(([, v]) => v.key !== proposalKey(p))))}
              apply={async (p) => {
                const r = await api.advisorEdit(termId, {
                  student: p.student,
                  course: p.course,
                  to: p.to,
                  // round 8: cut before a character, never inside an emoji (store.ts withoutCutHalf keeps an older
                  // tab's cut up to it)
                  reason: cutWhole(`From Ask: ${q}`, 500),
                  baseVersionId: p.baseVersionId,
                  via: "ask",
                  citations: p.citations,
                });
                cited.current.set(r.versionId, p.citations);
                markChanged([r.change]); // the course the student is in now, for a switch too
                setTick((n) => n + 1);
                await onChanged(r);
                return r;
              }}
              undo={async (versionId, p) => {
                const r = await api.advisorRevert(termId, versionId, p.citations);
                setTick((n) => n + 1);
                await onChanged(r);
              }}
            />
          )}
        </div>
      ))}
    </Panel>
  );
}
