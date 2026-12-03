"use client";
// Records: every term on file (admin: new term, archive, delete), the selected term's runs with per-run restore and
// docs-style version history, compare two runs (or a past term's totals), and the append-only audit log.
// Contract §3 (terms, runs, versions, restore, compare, audit) and §7 "History".
import { IfCanDownload, IfCanEdit } from "@/components/Allowed";
import { Download, GitBranch, Plus, RotateCcw, Search, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { AddFileForm } from "@/components/AddFileForm";
import { useApp } from "@/components/AppProvider";
import { AskUndoButton, undoneLine } from "@/components/AskUndoButton";
import { useConfirm } from "@/components/ConfirmDialog";
import { FileList, FileRow, useDeleteFile, useFileDownload } from "@/components/FileRows";
import { NewTermForm } from "@/components/NewTermForm";
import { PageHeader } from "@/components/PageHeader";
import { RuledTable } from "@/components/RuledTable";
import { RunDetails } from "@/components/RunDetails";
import { Button, Chip, cx, Field, Notice, Panel, Stamp } from "@/components/ui";
import * as api from "@/lib/api";
import { mergeEvents } from "@/lib/run-events";
import { runEvents } from "@/lib/run-events-tab";
import { ALL_PROGRAMS, SHARED_INPUTS, finalRunIdOf } from "@/lib/archive-naming";
import { ARCHIVE_PRIVACY_LINE } from "@/lib/archive-privacy";
import {
  changeLogSheets,
  countsWords,
  FINAL_AMENDED,
  isSettingsChange,
  LOG_CSV_HEADER,
  logCsvRows,
  logKindWords,
  parentRef,
  parentWords,
  settingsChange,
  TERM_FILES,
  VERSION_KIND_WORDS,
} from "@/lib/changelog-workbook";
import { ownWrite } from "@/lib/live-text";
import {
  DATA_MODE_FILE_PREFIX,
  dataModeOf,
  type AccessLogEntry,
  type ArchiveFile,
  type AuditAction,
  type AuditEvent,
  type CompareResult,
  type PostAuditBody,
  type Run,
  type Summary,
  type TermLog,
  type TermWithHead,
  type Version,
} from "@/lib/types";
import { ADVISOR_AUDIT_HASH, filterByActor, type AuditWho } from "@/lib/advisor-activity";
import { describeBatchChanges, describeMoveAudit, describeUndoChange, overRoomConfirmedLine, overRoomKeptLine } from "@/lib/audit-text";
import { errorText, saveCsv, saveXlsx as saveWorkbook, slug, when, who } from "@/lib/files";
import { PURGE_STARTED_LABEL, purgeDone, purgeExplainer, purgeProgress, RESTORE_PURGE_STARTED, restoredNote, restoreQuestion } from "@/lib/owner-text";
import { friendlyFileName } from "@/lib/file-label";
import { permissionsSentence } from "@/lib/permissions";
import { answerWords, questionWords } from "@/lib/sheet-questions";
import { pickLabel } from "@/lib/choices";
import { versionKindWords } from "@/lib/review-words";
import { OLD_MEASURE, OLD_MEASURE_TITLE, oldSpreadMeasure, SPREAD_OK, sameSpreadMeasure } from "@/lib/spread";
import { ReasonDialog } from "../results/shared";
import s from "./page.module.css";

const programsText = (scope: string[], all?: number) => (scope.length ? scope.join(", ") : all ? `All ${all}` : "All");

/** 2026-11-19 (review of #140): beside a spread saved under the old measure, in the terms, runs and versions tables: a
 *  faint "old measure", so a column that holds both does not read as one figure. Such a spread is never coloured (the
 *  threshold is of the measure now). null for a spread of the measure now. */
const oldMeasureMark = (sm: Summary | null | undefined) =>
  oldSpreadMeasure(sm) ? (
    <>
      {" "}
      <span className="faint tiny" title={OLD_MEASURE_TITLE}>
        {OLD_MEASURE}
      </span>
    </>
  ) : null;

type Act = (name: string, fn: () => Promise<string | void>) => Promise<void>;

/** One busy/error/note triple shared by every action on the page. */
function useAct() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const act: Act = async (name, fn) => {
    setBusy(name);
    setError(null);
    setNote(null);
    try {
      const msg = await fn();
      if (msg) setNote(msg);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const banner = (
    <div aria-live="polite" className="stack-sm">
      {error && <Notice tone="bad">{error}</Notice>}
      {note && <Notice tone="ok">{note}</Notice>}
    </div>
  );
  return { busy, act, banner };
}

const FERPA_SYNTHETIC = (
  <>
    <strong>Demo data only.</strong> This term holds records made by the app, not real students.
  </>
);
const TEST_TERM = (
  <>
    <strong>Test term.</strong> A rehearsal, not the real class: every file from it is marked TEST DATA.
  </>
);

function termStamp(t: TermWithHead) {
  if (t.status === "final") return <Stamp>FINAL</Stamp>;
  if (t.status === "archived") return <Stamp tone="ink">ARCHIVED</Stamp>;
  return <Stamp tone="ink">IN PROGRESS</Stamp>;
}

export default function HistoryPage() {
  const { term, terms, role, setTermId, refreshTerms } = useApp();
  const { confirm: ask, dialog: askDialog } = useConfirm();
  const router = useRouter();
  const { busy, act, banner } = useAct();
  const [program, setProgram] = useState("");
  const [cmpTermId, setCmpTermId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<
    { kind: "new" } | { kind: "past" } | { kind: "delete"; term: TermWithHead } | null
  >(null);
  const admin = role === "admin" || role === "superadmin"; // can create, archive and delete terms
  const opener = useRef<HTMLElement | null>(null); // the row's "More" button: focus goes back there after Delete

  // A past year's term, once created: switch to it (when the refreshed list has it) and upload its files.
  const [pastTermId, setPastTermId] = useState<string | null>(null);
  useEffect(() => {
    if (!pastTermId || !terms.some((t) => t.id === pastTermId)) return;
    setTermId(pastTermId);
    router.push("/upload");
  }, [pastTermId, terms, setTermId, router]);

  // Dashboard (and deep links) use /history#new-term so Erin lands on the create dialog in one click.
  // Re-run when the hash changes too (e.g. Cancel cleared it, then she uses the dashboard link again
  // without a full remount — Next can soft-nav back to the same History page).
  useEffect(() => {
    if (!admin) return;
    const openFromHash = () => {
      if (typeof location !== "undefined" && location.hash === "#new-term") setDialog({ kind: "new" });
    };
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    return () => window.removeEventListener("hashchange", openFromHash);
  }, [admin]);

  const allPrograms = [
    ...new Set(terms.flatMap((t) => [...t.programsInScope, ...t.programs.map((p) => p.name)])),
  ].sort();
  const shown = terms.filter(
    (t) =>
      !program ||
      (t.programsInScope.length
        ? t.programsInScope.includes(program)
        : !t.programs.length || t.programs.some((p) => p.name === program)),
  );

  const compareWith = (t: TermWithHead) => {
    setCmpTermId(t.id);
    requestAnimationFrame(() => document.getElementById("compare")?.scrollIntoView({ block: "start" }));
  };

  return (
    <>
      <PageHeader title="History & activity log" eyebrow="Records · all years">
        Every run and version of every term, who changed what and when, and the files that were downloaded. Compare
        two runs or bring an earlier one back from here.
      </PageHeader>
      {term && term.dataMode === "synthetic" && <Notice tone="warn">{FERPA_SYNTHETIC}</Notice>}
      {term && term.dataMode === "test" && <Notice tone="warn">{TEST_TERM}</Notice>}
      {banner}

      <Panel
        flush
        title={
          <>
            All terms on file{" "}
            <Chip tone="outline">History across years</Chip>
          </>
        }
        actions={
          <>
            <label className="sr-only" htmlFor="program-filter">
              Filter terms by program
            </label>
            <select
              id="program-filter"
              className={cx("input", s.select)}
              value={program}
              onChange={(e) => setProgram(e.target.value)}
            >
              <option value="">All programs</option>
              {allPrograms.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            {admin && (
              <>
                <Button icon={Upload} size="sm" onClick={() => setDialog({ kind: "past" })}>
                  Add a past year
                </Button>
                <Button icon={Plus} size="sm" variant="primary" onClick={() => setDialog({ kind: "new" })}>
                  Start a new term
                </Button>
              </>
            )}
          </>
        }
      >
        <RuledTable
          caption="All terms on file"
          rows={shown}
          rowKey={(t) => t.id}
          rowClassName={(t) => (t.id === term?.id ? s.marked : undefined)}
          empty={program ? `No term includes ${program}.` : "No terms yet."}
          columns={[
            {
              key: "name",
              header: "Term",
              render: (t) => (
                <span>
                  <strong>{t.name}</strong>
                  {t.id === term?.id && <span className="sr-only"> (current term)</span>}
                </span>
              ),
            },
            {
              key: "how",
              header: "How it was made",
              render: (t) =>
                t.headRun?.kind === "baseline" ? (
                  t.headRun.label || "Stored from the Master sheet"
                ) : t.runCounter ? (
                  "Runs in this tool" // round 9 (QA U16): "Pilot" was a leftover word
                ) : (
                  <span className="muted">No runs yet</span>
                ),
            },
            {
              key: "programs",
              header: "Programs",
              render: (t) => programsText(t.programsInScope, t.programs.length),
            },
            {
              key: "students",
              header: "Students",
              num: true,
              mono: true,
              render: (t) => t.headRun?.summary.students ?? "—",
            },
            { key: "runs", header: "Runs", num: true, mono: true, render: (t) => t.runCounter },
            {
              key: "conflicts",
              header: "Conflicts",
              num: true,
              mono: true,
              render: (t) => t.headRun?.summary.hardConflicts ?? "—",
            },
            {
              key: "spread",
              header: "Max spread",
              num: true,
              mono: true,
              render: (t) => {
                const sm = t.headRun?.summary;
                const v = sm?.maxSectionSpread;
                if (v === undefined) return "—";
                return (
                  <>
                    <span className={cx(!oldSpreadMeasure(sm) && v > SPREAD_OK && "tone-warn strong")}>{v}</span>
                    {oldMeasureMark(sm)}
                  </>
                );
              },
            },
            { key: "status", header: "Status", render: termStamp },
            {
              key: "actions",
              header: <span className="sr-only">Actions</span>,
              render: (t) => (
                <div className={s.rowActions}>
                  {t.id === term?.id ? (
                    <span className="tiny muted">Current term</span>
                  ) : (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => setTermId(t.id)} aria-label={`Open ${t.name}`}>
                        Open
                      </Button>
                      {term && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => compareWith(t)}
                          aria-label={`Compare ${t.name} with ${term.name}`}
                        >
                          Compare
                        </Button>
                      )}
                    </>
                  )}
                  {admin && (
                    <details
                      className={s.menu}
                      onKeyDown={(e) => {
                        if (e.key === "Escape" && e.currentTarget.open) {
                          e.currentTarget.open = false;
                          e.currentTarget.querySelector("summary")?.focus();
                        }
                      }}
                    >
                      <summary aria-label={`More actions for ${t.name}`}>More</summary>
                      {/* any choice closes the menu */}
                      <div onClick={(e) => e.currentTarget.closest("details")?.removeAttribute("open")}>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!!busy || t.status === "archived"}
                          onClick={() =>
                            act("archive", async () => {
                              if (!(await ask({ title: `Archive ${t.name}?`, body: "It stays readable but nothing in it can change.", confirmLabel: "Archive" }))) return;
                              await api.patchTerm(t.id, { status: "archived" });
                              await refreshTerms();
                              return `${t.name} is archived.`;
                            })
                          }
                        >
                          Archive
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={!!busy}
                          onClick={(e) => {
                            opener.current = e.currentTarget.closest("details")?.querySelector("summary") ?? null;
                            setDialog({ kind: "delete", term: t });
                          }}
                        >
                          Delete…
                        </Button>
                      </div>
                    </details>
                  )}
                </div>
              ),
            },
          ]}
        />
      </Panel>

      {term ? (
        <TermRecords
          key={term.id}
          term={term}
          cmpTerm={cmpTermId && cmpTermId !== term.id ? (terms.find((t) => t.id === cmpTermId) ?? null) : null}
          clearCmpTerm={() => setCmpTermId(null)}
          act={act}
          busy={busy}
        />
      ) : (
        <div className={cx("texture-timetable", s.empty)}>
          <p className="strong">No term yet for incoming students</p>
          <p className="small muted">
            {admin
              ? "Press Start a new term, then upload school files and run the scheduler."
              : "Ask an admin to start a new term."}
          </p>
          {admin && (
            <Button icon={Plus} variant="primary" onClick={() => setDialog({ kind: "new" })}>
              Start a new term
            </Button>
          )}
        </div>
      )}

      {admin && <PermissionChanges superAdmin={role === "superadmin"} />}

      <p className={cx("small muted", s.footnote)}>
        Run history and the audit log are kept per term, across years; nothing is deleted automatically. An admin can
        archive a term (it becomes read-only) or delete it by typing its name: it disappears from every page, and a
        super admin still sees who deleted it and its audit log under Deleted terms. The App owner or a co-owner can then delete it
        permanently there; a short purge record stays.
      </p>
      {role === "superadmin" && <DeletedTerms refreshKey={(terms ?? []).map((t) => t.id).join(",")} />}

      <Dialog
        open={dialog !== null}
        onClose={() => {
          setDialog(null);
          // Only clear the deep-link hash while still on History. After create, onCreated navigates to
          // /upload — replacing the URL with /history here raced that push and bounced Erin off Upload.
          if (
            typeof location !== "undefined" &&
            location.pathname === "/history" &&
            location.hash === "#new-term"
          ) {
            history.replaceState(null, "", "/history");
          }
          opener.current?.focus(); // runs after the native focus restore (to the hidden Delete… button)
          opener.current = null;
        }}
        title={
          dialog?.kind === "delete"
            ? `Delete ${dialog.term.name}`
            : dialog?.kind === "past"
              ? "Add a past year"
              : "Start a new term"
        }
      >
        {dialog?.kind === "new" && (
          <NewTermForm
            onDone={() => setDialog(null)}
            onCreated={(id) => {
              setTermId(id);
              // Drop the deep-link hash before leaving History so dialog close cannot rewrite the URL.
              if (typeof location !== "undefined" && location.hash === "#new-term") {
                history.replaceState(null, "", "/history");
              }
              router.push("/upload");
            }}
          />
        )}
        {dialog?.kind === "past" && (
          <NewTermForm past onDone={() => setDialog(null)} onCreated={setPastTermId} />
        )}
        {dialog?.kind === "delete" && (
          <DeleteForm term={dialog.term} onDone={() => setDialog(null)} act={act} busy={busy} />
        )}
      </Dialog>
      {askDialog}
    </>
  );
}

// ---------------------------------------------------------------- dialogs

/** Super admins: soft-deleted terms, who deleted them, and their audit logs (GET …/audit still answers for them). Round
 *  6 §4.1: the App owner can delete one permanently here (type the name, confirm with Google, then it runs in chunks
 *  with a progress line); the purge record stays and the hidden activity record is never touched. */
function DeletedTerms({ refreshKey }: { refreshKey: string }) {
  const { ownerPowers, refreshTerms } = useApp(); // round 9: the App owner or a co-owner deletes permanently
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [list, setList] = useState<TermWithHead[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [purging, setPurging] = useState<TermWithHead | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);
  /** Round 9: put a deleted term back the way it was (open, final or archived), its files back in their folders. */
  const restore = async (t: TermWithHead) => {
    const back = t.previousStatus ?? "archived";
    const ok = await confirm({
      title: `Restore ${t.name}?`,
      confirmLabel: "Restore",
      body: restoreQuestion(t.name, back, !!t.previousStatus),
    });
    if (!ok) return;
    setRestoring(t.id);
    setError(null);
    setNote(null);
    try {
      const { term } = await api.restoreTerm(t.id);
      setList((cur) => (cur ?? []).filter((x) => x.id !== t.id));
      setNote(restoredNote(term.name, term.status));
      await refreshTerms();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setRestoring(null);
    }
  };
  useEffect(() => {
    // re-read when the live term list changes (a term was just deleted or restored), not only on mount
    let live = true;
    api.listDeletedTerms().then(
      (r) => live && setList(r.terms),
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [refreshKey]);
  const download = async (t: TermWithHead) => {
    try {
      const { events } = await api.listAudit(t.id);
      // round 8 (F10): every file the browser builds carries the term's data-mode prefix (DEMO_, TEST_)
      const build = () =>
        saveWorkbook(`${DATA_MODE_FILE_PREFIX[dataModeOf(t.dataMode)]}audit_${slug(t.name)}_deleted.xlsx`, [
          {
            name: "Audit",
            header: ["ts", "actor", "action", "student", "course", "from", "to", "reason", "meta"],
            rows: events.map((e) => [e.ts, e.actor, e.action, e.student, e.course, e.from, e.to, e.reason, JSON.stringify(e.meta)]),
          },
        ]);
      // the claim first, as everywhere (round 6 §3.1); a term with no run has nothing to name in it
      const run = t.headRun;
      if (run) await api.claimThenBuild(() => api.postAudit(t.id, { action: "export", runId: run.id, versionId: run.headVersionId, file: "audit.xlsx" }), build);
      else await build();
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <Panel flush title="Deleted terms" actions={<p className="small muted">Super admins only · kept until purged · Restore puts one back</p>}>
      <div aria-live="polite">
        {error && <Notice tone="bad">{error}</Notice>}
        {note && <Notice tone="ok">{note}</Notice>}
      </div>
      <RuledTable
        caption="Deleted terms"
        tight
        rows={list ?? []}
        rowKey={(t) => t.id}
        empty={list ? "No deleted terms." : "Loading…"}
        columns={[
          { key: "name", header: "Term", render: (t) => t.name },
          { key: "by", header: "Deleted by", render: (t) => <span title={t.deletedBy ?? ""}>{who(t.deletedBy ?? "")}</span> },
          { key: "at", header: "When", className: "nowrap", render: (t) => (t.deletedAt ? when(t.deletedAt) : "—") },
          {
            key: "audit",
            header: "Audit log",
            render: (t) => (
              <IfCanDownload>
                <Button size="sm" icon={Download} aria-label={`Audit log of ${t.name}, .xlsx`} onClick={() => void download(t)}>
                  .xlsx
                </Button>
              </IfCanDownload>
            ),
          },
          {
            key: "restore",
            header: <span className="sr-only">Restore</span>,
            // round 9 review: a term whose permanent delete has started can only be finished (the server refuses, 409)
            render: (t: TermWithHead) =>
              t.purge ? (
                <span className="small muted" title={RESTORE_PURGE_STARTED}>
                  {PURGE_STARTED_LABEL}
                </span>
              ) : (
                <Button size="sm" variant="ghost" icon={RotateCcw} disabled={restoring !== null} aria-label={`Restore ${t.name}`} onClick={() => void restore(t)}>
                  {restoring === t.id ? "Restoring…" : "Restore"}
                </Button>
              ),
          },
          ...(ownerPowers
            ? [
                {
                  key: "purge",
                  header: <span className="sr-only">Delete permanently</span>,
                  render: (t: TermWithHead) => (
                    <Button size="sm" variant="ghost" aria-label={`Delete ${t.name} permanently`} onClick={() => setPurging(t)}>
                      Delete permanently
                    </Button>
                  ),
                },
              ]
            : []),
        ]}
      />
      <Dialog open={purging !== null} onClose={() => setPurging(null)} titleId="purge-title" title={purging ? `Delete ${purging.name} permanently` : "Delete permanently"}>
        {purging && (
          <PurgeForm
            term={purging}
            onClose={() => setPurging(null)}
            onDone={(t) => {
              setPurging(null);
              setList((cur) => (cur ?? []).filter((x) => x.id !== t.id));
              setError(null);
              setNote(purgeDone(t.name));
            }}
          />
        )}
      </Dialog>
      {confirmDialog}
    </Panel>
  );
}

/** The permanent delete: type the term's name, confirm with Google, then POST …/purge again and again (≤ 400 deletes per
 *  call on the server, resumable) with a progress line until it says done. A failure leaves what's left for the next
 *  try; pressing the button again carries on where it stopped. */
function PurgeForm({ term, onClose, onDone }: { term: TermWithHead; onClose: () => void; onDone: (t: TermWithHead) => void }) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (typed !== term.name) return;
    setBusy(true);
    setError(null);
    try {
      // the first chunk confirms with Google first; the next ones reuse that sign-in (and ask again only if the server
      // does, after 5 minutes)
      let r = await api.withFreshSignIn(() => api.purgeTerm(term.id, typed), { confirmFirst: true });
      setProgress(purgeProgress(r.deleted, r.total));
      for (let i = 0; !r.done && i < 500; i++) {
        r = await api.withFreshSignIn(() => api.purgeTerm(term.id, typed));
        setProgress(purgeProgress(r.deleted, r.total));
      }
      if (!r.done) throw new Error("The delete stopped before the end. Press Delete permanently again to carry on.");
      onDone(term);
    } catch (err) {
      setError(`${errorText(err)} What was already deleted stays deleted; pressing the button again carries on.`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="stack-sm" onSubmit={(e) => void submit(e)}>
      <Notice tone="warn">{purgeExplainer(term.name)}</Notice>
      <Field label="Type the term's name to confirm">
        <input value={typed} autoComplete="off" onChange={(e) => setTyped(e.target.value)} disabled={busy} />
      </Field>
      <p className="small muted">Deleting opens Google sign-in again, to confirm it&apos;s you.</p>
      <div aria-live="polite" className="stack-sm">
        {progress && (
          <p className="small" role="status">
            {progress}
          </p>
        )}
        {error && <Notice tone="bad">{error}</Notice>}
      </div>
      <div className="cluster">
        <Button className="push" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" variant="danger" disabled={busy || typed !== term.name}>
          {busy ? "Deleting…" : "Delete permanently"}
        </Button>
      </div>
    </form>
  );
}

function Dialog({
  open,
  onClose,
  title,
  titleId = "dialog-title",
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  /** Unique per dialog on the page (the permanent delete has its own). */
  titleId?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (open && d && !d.open) d.showModal();
    if (!open && d?.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className={s.dialog} onClose={onClose} aria-labelledby={titleId}>
      {/* no Close button (Esc and Cancel close it), so focus starts on the first field, like ReasonDialog */}
      <header className={s.dialogHead}>
        <h2 id={titleId} className="panel-title">
          {title}
        </h2>
      </header>
      <div className={s.dialogBody}>{children}</div>
    </dialog>
  );
}

function DeleteForm({
  term,
  onDone,
  act,
  busy,
}: {
  term: TermWithHead;
  onDone: () => void;
  act: Act;
  busy: string | null;
}) {
  const { refreshTerms } = useApp();
  const [typed, setTyped] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void act("delete", async () => {
      await api.patchTerm(term.id, { status: "deleted", confirmName: typed });
      await refreshTerms();
      onDone();
      return `${term.name} was deleted. A super admin can still read its audit log under Deleted terms.`;
    });
  };
  return (
    <form className="stack-sm" onSubmit={submit}>
      <Notice tone="warn">
        {term.name} and its {term.runCounter} run{term.runCounter === 1 ? "" : "s"} disappear from every page. This is
        recorded in the audit log.
      </Notice>
      <Field label={`Type ${term.name} to confirm`}>
        <input value={typed} autoComplete="off" onChange={(e) => setTyped(e.target.value)} />
      </Field>
      <div className="cluster">
        <Button className="push" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" variant="danger" disabled={!!busy || typed !== term.name}>
          {busy === "delete" ? "Deleting…" : "Delete term"}
        </Button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- the selected term: runs, versions, compare, audit

const METRICS: { key: Exclude<keyof Summary, "spreadMeasure">; label: string; better: boolean }[] = [
  { key: "unplaced", label: "Needs attention", better: true },
  { key: "maxSectionSpread", label: "Max section spread", better: true },
  { key: "studentsWithLongDays", label: "Students with a long day", better: true },
  { key: "overCapacitySections", label: "Over the max", better: true },
  { key: "hardConflicts", label: "Time conflicts", better: true },
  { key: "students", label: "Students", better: false },
];

const ACTION_LABEL: Record<AuditAction, string> = {
  term_created: "New term",
  term_archived: "Archive",
  term_deleted: "Delete",
  term_restored: "Restored", // round 9
  dataset_uploaded: "Upload",
  mapping_saved: "Mapping",
  choices_synced: "Choices",
  choice_set: "Choice",
  choice_undone: "Choice undone",
  sheet_questions_synced: "Sheet questions",
  sheet_answer_set: "Sheet answer",
  sheet_answer_undone: "Sheet answer undone",
  run_unfinalized: "Undo final",
  run_created: "Run",
  move: "Move",
  drop: "Drop",
  add: "Add",
  swap: "Swap",
  override: "Override",
  lock: "Lock",
  unlock: "Unlock",
  undo: "Undo",
  batch: "Change",
  run_finalized: "Final",
  run_labelled: "Label",
  restore: "Restore",
  export: "Export",
  copy_ids: "Copy IDs",
  acknowledge: "Acknowledge",
  mark_sent: "Sent",
  // advisors (brief 4)
  advisor_view: "Advisor view",
  advisor_asked: "Advisor asked",
  change_requested: "Change requested",
  change_withdrawn: "Request withdrawn",
  change_approved: "Request approved",
  change_rejected: "Request rejected",
  // round 5
  advisor_edit: "Advisor edit",
  advisor_edit_reverted: "Advisor revert",
  ask_change_applied: "Ask change",
  ask_change_undone: "Ask undo",
  // round 10 (F1): settings edits (K5)
  room_capacity_changed: "Room capacity",
  term_settings_changed: "Settings",
  section_max_changed: "Section max",
  section_room_changed: "Section room",
  room_removed: "Room removed", // 2026-11-05: a room taken off the workspace's rooms on file
  room_decision_accepted: "Room decision", // PR 4b-1: a room recommendation accepted
  room_decision_revoked: "Room decision revoked", // PR 4b-1: revoked, or reopened with one it depended on
};

/** 2026-11-21 (the owner): the detail of a choice row saved under the retired "which default" question (no override
 *  mark), whose pick no longer applies. Review (2026-11-21): the choice is built as if nothing was picked, which is its
 *  first course for a cell of the curriculum; History does not know which kind a row's choice was (Upload says). */
const RETIRED_PICK_WORDS = "Picked under the old \"which default\" question; no longer applied (the choice is built as if nothing was picked, unless an override is picked)";
/** Review (2026-11-21, round 4): the detail of an undone override. It said "the requirement takes its first course
 *  again", which is not what a build does for a choice found on the Conflict Sheets only (it adds no course unless the
 *  program's curriculum lists two of its courses). The same form as RETIRED_PICK_WORDS, naming the usual case. */
const PICK_UNDONE_WORDS = "Pick undone; the choice is built as if nothing was picked (for a cell of the Curriculum map, its first course)";

/** "95-703 C" -> "C" when the course is known. */
const short = (key: string | null, course: string | null) =>
  key && course && key.startsWith(`${course} `) ? key.slice(course.length + 1) : (key ?? "—");

function describe(e: AuditEvent, runNo: (id: unknown) => string) {
  const m = e.meta;
  const t = (k: string) => (typeof m[k] === "string" ? (m[k] as string) : "");
  const run = runNo(e.runId);
  let label = ACTION_LABEL[e.action];
  let change = "";
  let detail = "";
  switch (e.action) {
    case "move": {
      const move = describeMoveAudit(e);
      label = move.label;
      change = move.change;
      break;
    }
    case "add":
    case "override":
      change = `${short(e.to, e.course)}`;
      break;
    case "swap":
      change = `${short(e.to, e.course)} · dropped ${typeof m.alsoDrop === "string" ? m.alsoDrop : "a course"}`;
      break;
    case "drop":
      change = `${short(e.from, e.course)} → dropped`;
      break;
    case "lock":
    case "unlock":
      change = short(e.to ?? e.from, e.course);
      break;
    case "undo":
      change = describeUndoChange(e, run);
      detail = typeof m.undoneKind === "string" ? `Undid ${m.undoneKind}` : "Undid last change";
      break;
    case "restore":
      // round 10 (V3): a new draft from an older version names the version (fromHead false), like a branch
      change =
        m.scope === "run"
          ? `Run ${runNo(m.fromRunId)}${m.fromHead === false && typeof m.fromVersionNumber === "number" ? ` v${m.fromVersionNumber}` : ""} → Run ${run}`
          : `Run ${run} · earlier version`;
      detail = m.scope !== "run" ? "Restored a version" : m.fromHead === false ? "New draft from an older version" : "Restored as a new run";
      break;
    case "run_created": {
      const ri = m.reimport as { filename: string; applied: number; rejected: number } | null;
      const programs = (m.programs as string[] | undefined) ?? [];
      if (m.kind === "withdrawals") {
        label = "Student withdrawals";
        change = `Run #${m.number}`;
        detail = `${m.withdrawals} withdrawn · ${m.moves} section moves`;
      } else if (m.kind === "reimport" || m.kind === "baseline") {
        label = m.kind === "reimport" ? "Imported edited sheet" : "Stored schedule";
        change = `${ri?.filename ?? "sheet"} → Run #${m.number}`;
        detail = ri ? `${ri.applied} applied as locks · ${ri.rejected} rejected` : "";
      } else {
        change = `Run #${m.number}`; // round 9: no build time shown (timingMs stays in the record)
        detail = `${programs.length ? programs.join(", ") : "All programs"}${m.practice ? " · practice" : ""}`;
      }
      break;
    }
    case "run_finalized": {
      change = `Run #${m.number} marked final`;
      // 2026-11-19 (build plan 8.2): the rooms accepted past their seats at Mark final, with their numbers
      const rooms = Array.isArray(m.overRoomConfirmed) ? (m.overRoomConfirmed as unknown[]).filter((x): x is string => typeof x === "string") : [];
      const total = typeof m.overRoomCount === "number" ? m.overRoomCount : rooms.length;
      if (rooms.length) detail = `Accepted past the room's seats: ${rooms.slice(0, 3).join(", ")}${total > 3 ? `, and ${total - 3} more` : ""}`;
      break;
    }
    case "run_unfinalized":
      change = `Run #${m.number} taken back from final`;
      detail = "Back to a draft";
      break;
    case "run_labelled":
      change = `Run ${run}`;
      detail = `Label “${t("label")}”`;
      break;
    case "dataset_uploaded":
      change = Object.values((m.files as Record<string, string>) ?? {}).join(", ");
      detail = m.created ? "New dataset" : "Same data as an earlier upload";
      break;
    case "mapping_saved":
      change = `Mapping “${t("name")}”`;
      detail = `${t("kind")} columns`;
      break;
    case "choices_synced":
      change = `${m.count ?? 0} choices found`;
      detail = "From the latest Convert";
      break;
    case "choice_set":
      change = `${t("program")}: ${(m.courses as string[] | undefined)?.join(" or ") ?? ""} → ${pickLabel(t("pick"))}`;
      // 2026-11-21 (the owner, "Stop applying them"): a row saved under the retired "which default" question has no
      // override mark; that pick no longer applies. The optional override's rows have it
      detail =
        m.override === true
          ? m.scope === "same"
            ? "One override applied to every program with this choice"
            : "Override for this program"
          : RETIRED_PICK_WORDS;
      break;
    case "choice_undone":
      change = `${t("program")}: ${(m.courses as string[] | undefined)?.join(" or ") ?? ""} (was ${pickLabel(t("pick"))})`;
      // round 4: History does not know which kind the choice was, so it promises no first course (Upload says what
      // each choice takes with no pick)
      detail = m.retired === true ? "Old pick cleared; it was saved under the old \"which default\" question and no longer applied" : PICK_UNDONE_WORDS;
      break;
    case "sheet_questions_synced":
      change = `${m.count ?? 0} questions about the exemptions sheet`;
      detail = "From the latest Convert";
      break;
    case "sheet_answer_set":
      change = `${questionWords(t("questionId"))}: ${answerWords(t("questionId"), t("answer"))}`;
      detail = m.scope === "same" ? "One answer given to several questions" : "Answered on Upload";
      break;
    case "sheet_answer_undone":
      change = `${questionWords(t("questionId"))} (was ${answerWords(t("questionId"), t("answer"))})`;
      detail = "Answer undone; it needs an answer again";
      break;
    case "export":
      // round 10 (V4, V5): the version log and the change log cover the whole term, not one run
      change = TERM_FILES.includes(t("file")) ? `${t("file")} · the whole term` : `${t("file")} · Run ${run}`;
      detail = "Downloaded";
      break;
    case "copy_ids":
      change = `${t("sectionKey")} IDs · Run ${run}`;
      detail = "Copied to the clipboard";
      break;
    case "acknowledge":
      change = `${t("item")} · Run ${run}`;
      detail = "Warning marked as seen before marking final";
      break;
    case "mark_sent":
      change = `${t("program")} workbook · Run ${run}`;
      detail = "Marked as sent";
      break;
    case "batch":
      change = describeBatchChanges(m.changes, typeof m.actions === "number" ? m.actions : 0);
      detail = e.reason || `${typeof m.actions === "number" ? m.actions : 0} change(s)`;
      break;
    case "advisor_view":
      change = t("file") ? `${t("file")} downloaded` : `${Array.isArray(m.programs) ? (m.programs as string[]).join(", ") : "their programs"} · ${typeof m.students === "number" ? `${m.students} students` : "schedules"}`;
      detail = t("file") ? "Program workbook" : "Student schedules viewed (one entry per hour)";
      break;
    case "advisor_asked":
      change = t("question");
      detail = m.refused ? "Refused (outside the advisor's scope)" : `Answered from ${t("source") === "model" ? "the model over scoped data" : "the data"}`;
      break;
    case "change_requested":
    case "change_withdrawn":
    case "change_approved":
    case "change_rejected":
      change = `${e.student ?? "—"} · ${e.course ?? ""} ${short(e.from, e.course)} → ${t("toCourse") && t("toCourse") !== e.course ? e.to : short(e.to, e.course)}`;
      detail = e.action === "change_requested" ? e.reason || "" : `${t("requester") ? `asked by ${t("requester").split("@")[0]}` : ""}${e.reason ? ` · “${e.reason}”` : ""}`;
      // round 10 (A9; V6): an approval saved on the FINAL run says so
      if (m.amendsFinal === true) detail = `${detail ? `${detail} · ` : ""}${FINAL_AMENDED}`;
      break;
    // round 10 (K5 writes them; V6): a room's capacity, a section's max, the term's settings, in words
    case "room_capacity_changed":
    case "section_max_changed":
    case "section_room_changed":
    case "room_decision_accepted":
    case "room_decision_revoked":
    case "term_settings_changed": {
      const w = settingsChange(e);
      change = w.change;
      detail = w.detail;
      break;
    }
    case "advisor_edit":
    case "advisor_edit_reverted":
    case "ask_change_applied":
    case "ask_change_undone": {
      // round 8: an Ask plan applied or undone as one version lists its rows, like a batch
      if (Array.isArray(m.changes) && m.changes.length) {
        change = describeBatchChanges(m.changes, typeof m.actions === "number" ? m.actions : 0);
        detail =
          e.action === "ask_change_undone"
            ? `Ask change undone by ${e.actor.split("@")[0]}${e.reason ? ` · ${e.reason}` : ""}`
            : `Applied from an Ask plan by ${e.actor.split("@")[0]}${t("request") ? ` · “${t("request")}”` : ""}`;
        break;
      }
      // the sentence: who changed which student's course, from → to (an alternative course shows in full)
      const alt = typeof m.alsoDrop === "string" ? ` (instead of ${m.alsoDrop})` : "";
      change = `${e.student ?? "—"} · ${e.course ?? ""} ${short(e.from, e.course)} → ${e.to ? short(e.to, e.course) : "not placed"}${alt}`;
      detail =
        e.action === "advisor_edit"
          ? `Applied directly by ${e.actor.split("@")[0]} (Can edit)`
          : e.action === "ask_change_applied"
            ? `Applied from an Ask proposal by ${e.actor.split("@")[0]}`
            : `Reverted by ${e.actor.split("@")[0]}`;
      break;
    }
    default:
      change = t("name");
  }
  // 2026-11-20: a save that went past a room's seats after the person confirmed it says so, with the room and its
  // numbers (Mark final's own line is above)
  // A build that left the office's placements in a room past its seats says which rooms, with their numbers
  const rooms = e.action === "run_finalized" ? "" : overRoomConfirmedLine(m) || overRoomKeptLine(m);
  if (rooms) detail = detail ? `${detail} · ${rooms}` : rooms;
  return { label, change, detail };
}

function runStamp(r: Run, headRunId: string | null) {
  const main =
    r.status === "final" ? (
      <Stamp>FINAL</Stamp>
    ) : r.status === "test" ? (
      <Stamp tone="ink">TEST</Stamp>
    ) : r.id !== headRunId ? (
      <Stamp tone="ink">SUPERSEDED</Stamp>
    ) : (
      <Stamp>DRAFT</Stamp>
    );
  return (
    <span className={s.stamps}>
      {main}
      {r.practice && <Stamp tone="ink">PRACTICE</Stamp>}
    </span>
  );
}

function TermRecords({
  term,
  cmpTerm,
  clearCmpTerm,
  act,
  busy,
}: {
  term: TermWithHead;
  cmpTerm: TermWithHead | null;
  clearCmpTerm: () => void;
  act: Act;
  busy: string | null;
}) {
  const { runId, setRun, refreshTerms, staff } = useApp();
  const router = useRouter();
  // 2026-11-20: a restore that would put a room past its seats is a question with a button, not an error (the server's
  // "over_room" with `pushed`, through api.withConfirms); "no" ends quietly
  const { confirm: askRoom, dialog: roomDialog } = useConfirm();
  const askSave = (label: string) => (code: api.ConfirmCode, message: string) => askRoom({ title: api.CONFIRM_TITLE[code], body: message, confirmLabel: label, danger: true });
  const [tick, setTick] = useState(0);
  const reload = () => setTick((n) => n + 1);
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [checked, setChecked] = useState<string[] | null>(null); // null = default pair
  const [openRunId, setOpenRunId] = useState<string | null>(null);
  const [versions, setVersions] = useState<{ runId: string; list: Version[] } | null>(null);
  const [cmp, setCmp] = useState<{ key: string; data?: CompareResult; error?: string } | null>(null);
  const [q, setQ] = useState("");
  // round 9 (QA A1): who wrote the events shown (the Dashboard's "Advisor edits today" opens #audit-advisors)
  const [byWhom, setByWhom] = useState<AuditWho>("all");
  const whoFromHash = useRef(false);
  const staffEmails = useMemo(() => new Set(staff.map((p) => p.email.toLowerCase())), [staff]);
  const [showChanges, setShowChanges] = useState(false);
  // round 10 (V6): every event, or only the settings changes (room capacities, section maxes, the term's settings)
  const [which, setWhich] = useState<"all" | "settings">("all");
  /** Round 10 (V4): the activity tabs, the audit log or the term's version log (/history#version-log opens it). The
   *  log is read only once its tab is opened (one page of the newest versions; Load older reads the next). Round 10
   *  (integration): the hash is read after mount, so the server's render and the first client render agree. */
  const [tab, setTab] = useState<"audit" | "log">("audit");
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the URL hash is not available during SSR
    if (location.hash === "#version-log") setTab("log");
  }, []);
  const [log, setLog] = useState<TermLog | null>(null);
  const [logError, setLogError] = useState<string | null>(null);
  const [logRunId, setLogRunId] = useState("");
  const [logQ, setLogQ] = useState("");
  /** Round 10 (V1): the version whose changes are shown under the version list, and what the compare answered. */
  const [changesOf, setChangesOf] = useState<string | null>(null);
  const [verDiff, setVerDiff] = useState<{ key: string; data?: CompareResult; error?: string } | null>(null);
  /** `draft` (round 10, V3): a new run from this version, not a restore of it inside its own run. */
  const [restoring, setRestoring] = useState<{ run: Run; version?: Version; draft?: boolean } | null>(null);
  const open = term.status === "open";
  const archived = term.status === "archived";

  // PR Q: where the next since-query starts. The log is read whole once (its own pages of 500, up to the caps); after a
  // change on this page (a restore, a new draft) only what was recorded since is read and merged by id, never the
  // whole log again. A since-answer cut at its page reads the whole log once more.
  const auditAsOf = useRef<{ termId: string; asOf: string; events: AuditEvent[]; truncated: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    const held = auditAsOf.current?.termId === term.id ? auditAsOf.current : null;
    const audit = async () => {
      const delta = held ? await api.listAudit(term.id, { since: held.asOf }) : null;
      if (held && delta && !delta.truncated && delta.asOf) {
        return { events: mergeEvents(held.events, delta.events), truncated: held.truncated, asOf: delta.asOf };
      }
      return api.listAudit(term.id);
    };
    Promise.all([api.listRuns(term.id), audit()]).then(
      ([r, a]) => {
        if (!live) return;
        auditAsOf.current = a.asOf ? { termId: term.id, asOf: a.asOf, events: a.events, truncated: a.truncated } : null;
        setRuns(r.runs);
        setEvents(a.events);
        setTruncated(a.truncated);
        if (!whoFromHash.current && location.hash === ADVISOR_AUDIT_HASH) {
          whoFromHash.current = true; // once: a later reload keeps whatever is picked then
          setByWhom("advisor");
          requestAnimationFrame(() => document.getElementById("audit")?.scrollIntoView());
        }
      },
      (e) => live && setLoadError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [term.id, tick]);

  // round 10 (V4): the log's first page when its tab opens, and again after a change on this page (reload)
  useEffect(() => {
    if (tab !== "log") return;
    let live = true;
    api.getTermLog(term.id).then(
      (r) => {
        if (!live) return;
        setLog(r);
        setLogError(null);
      },
      (e) => live && setLogError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [term.id, tab, tick]);

  // /history#compare: scroll once, after the tables above have rendered
  const loaded = runs !== null;
  useEffect(() => {
    if (loaded && location.hash === "#compare") document.getElementById("compare")?.scrollIntoView();
  }, [loaded]);

  useEffect(() => {
    if (!openRunId) return;
    let live = true;
    api.listVersions(term.id, openRunId).then(
      (r) => live && setVersions({ runId: openRunId, list: r.versions }),
      (e) => live && setLoadError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [term.id, openRunId, tick]);

  const byId = useMemo(() => new Map((runs ?? []).map((r) => [r.id, r])), [runs]);
  const runNo = (id: unknown) => (typeof id === "string" && byId.has(id) ? `#${byId.get(id)!.number}` : "—");

  // ---- compare: the two checked runs (older -> newer), or one checked run vs the head run ----
  const head = term.headRunId ? byId.get(term.headRunId) : undefined;
  const sel = (checked ?? (runs ?? []).slice(0, 2).map((r) => r.id))
    .map((id) => byId.get(id))
    .filter((r): r is Run => !!r);
  const pair = (sel.length === 1 && head && sel[0].id !== head.id ? [sel[0], head] : sel)
    .slice(0, 2)
    .sort((a, b) => a.number - b.number);
  const pairKey = pair.length === 2 ? pair.map((r) => `${r.id}:${r.headVersionId}`).join("|") : null;
  useEffect(() => {
    if (!pairKey || pair.length !== 2) return;
    let live = true;
    const [a, b] = pair;
    api.compare(term.id, { runId: a.id, versionId: a.headVersionId }, { runId: b.id, versionId: b.headVersionId }).then(
      (data) => live && setCmp({ key: pairKey, data }),
      (e) => live && setCmp({ key: pairKey, error: errorText(e) }),
    );
    return () => {
      live = false;
    };
    // pair is derived from pairKey
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term.id, pairKey]);
  const result = cmp?.key === pairKey ? cmp : null;

  const toggle = (id: string) => {
    clearCmpTerm();
    const cur = sel.map((r) => r.id);
    setChecked(cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id].slice(-2));
  };

  const record = async (body: PostAuditBody) => {
    const { event } = await api.postAudit(term.id, body); // a repeat returns the first event
    runEvents.remember(term.id, event);
    if (auditAsOf.current?.termId === term.id) auditAsOf.current.events = mergeEvents(auditAsOf.current.events, [event]);
    setEvents((ev) => [event, ...(ev ?? []).filter((e) => e.id !== event.id)]);
  };

  const restoreRun = (r: Run, reason: string) =>
    act(`restore-${r.id}`, async () => {
      const res = await api.withConfirms((confirms) => api.restoreRun(term.id, r.id, { baseRunId: term.headRunId, reason, ...confirms }), askSave("Restore anyway"));
      if (!res) return; // the person said no: nothing was saved
      setRun(res.run.id, res.version.id);
      await refreshTerms();
      reload();
      return `Restored Run #${r.number} as Run #${res.run.number}; it is now the working run.`;
    });

  /** Round 10 (V3): a new draft run from any version of any run (a branch from an older commit). On a final term it
   *  opens the term again, like Restore; never on an archive, and not from the working draft itself (that would only
   *  copy what is already the working run). */
  const canBranch = (r: Run, v: Version) => !archived && !(open && r.id === term.headRunId && v.id === r.headVersionId);
  const draftFrom = (r: Run, v: Version, reason: string) =>
    act(`draft-${v.id}`, async () => {
      const res = await api.withConfirms((confirms) => api.restoreRun(term.id, r.id, { baseRunId: term.headRunId, reason, fromVersionId: v.id, ...confirms }), askSave("Start the draft anyway"));
      if (!res) return; // the person said no: nothing was saved
      setRun(res.run.id, res.version.id);
      await refreshTerms();
      reload();
      return `Run #${res.run.number} is a new draft from v${v.number} of Run #${r.number}; it is now the working run.`;
    });

  const openRun = openRunId ? byId.get(openRunId) : undefined;
  const vlist = versions?.runId === openRunId ? versions.list : null;
  // round 8: the Ask applies a later undo already took back (their undo names them in revertOf)
  const undoneAsk = useMemo(() => new Set((vlist ?? []).map((v) => v.revertOf).filter((id): id is string => !!id)), [vlist]);
  // ---- round 10 (V1): one version against the one it was made from, like git show (2 version reads, cached) ----
  const changesV = changesOf && openRun ? (vlist?.find((v) => v.id === changesOf) ?? null) : null;
  const changesParent = changesV && openRun ? parentRef(openRun, changesV) : null;
  const changesKey = changesV && changesParent && openRun ? `${changesParent.runId}:${changesParent.versionId}|${openRun.id}:${changesV.id}` : null;
  useEffect(() => {
    if (!changesKey || !changesParent || !changesV || !openRun) return;
    let live = true;
    api.compare(term.id, changesParent, { runId: openRun.id, versionId: changesV.id }).then(
      (data) => live && setVerDiff({ key: changesKey, data }),
      (e) => live && setVerDiff({ key: changesKey, error: errorText(e) }),
    );
    return () => {
      live = false;
    };
    // the refs are derived from changesKey
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term.id, changesKey]);
  const changes = verDiff?.key === changesKey ? verDiff : null;
  const restoreVersion = (r: Run, v: Version, reason: string) =>
    act(`version-${v.id}`, async () => {
      const res = await api.withConfirms(
        (confirms) => api.createVersion(term.id, r.id, { kind: "restore", baseVersionId: r.headVersionId, fromVersionId: v.id, reason, ...confirms }),
        askSave("Restore anyway"),
      );
      if (!res) return; // the person said no: nothing was saved
      ownWrite(res.version.id);
      if (r.id === runId) setRun(r.id, res.version.id);
      await refreshTerms();
      reload();
      return `Restored v${v.number}; Run #${r.number} is now at v${res.version.number}.`;
    });

  // ---- audit ----
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return filterByActor(events ?? [], byWhom, staffEmails)
      .filter((e) => which === "all" || isSettingsChange(e.action))
      .map((e) => ({ e, ...describe(e, runNo) }))
      .filter(
        ({ e, label, change, detail }) =>
          !needle ||
          [when(e.ts), e.actor, label, e.action, e.student, e.course, change, e.reason ?? detail]
            .join(" ")
            .toLowerCase()
            .includes(needle),
      );
    // runNo only depends on byId
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events, q, byId, byWhom, staffEmails, which]);

  const auditRef = term.headRun ? { runId: term.headRun.id, versionId: term.headRun.headVersionId } : null;

  // ---- round 10 (V4): the version log, filtered on screen; Load older appends the page before ----
  const logRuns = useMemo(() => new Map((log?.runs ?? []).map((r) => [r.id, r])), [log]);
  const logRows = useMemo(() => {
    const needle = logQ.trim().toLowerCase();
    return (log?.versions ?? [])
      .filter((v) => !logRunId || v.runId === logRunId)
      .map((v) => ({ v, what: logKindWords(v), from: parentWords(v, logRuns, log?.versions ?? []) }))
      .filter(
        ({ v, what, from }) =>
          !needle ||
          [when(v.createdAt), v.actor, what, v.reason, from, `run #${v.runNumber}`, `v${v.number}`, v.amendsFinal ? FINAL_AMENDED : ""]
            .join(" ")
            .toLowerCase()
            .includes(needle),
      );
  }, [log, logRuns, logRunId, logQ]);
  const loadOlder = () =>
    act("log-older", async () => {
      if (!log?.nextBefore) return;
      const page = await api.getTermLog(term.id, { before: log.nextBefore });
      setLog((cur) => {
        if (!cur) return page;
        const have = new Set(cur.versions.map((v) => `${v.runId}/${v.id}`));
        const runs = [...cur.runs, ...page.runs.filter((r) => !cur.runs.some((x) => x.id === r.id))];
        return { runs, versions: [...cur.versions, ...page.versions.filter((v) => !have.has(`${v.runId}/${v.id}`))], truncated: page.truncated, nextBefore: page.nextBefore };
      });
    });
  const openVersion = (runIdToOpen: string, versionId: string) => {
    setRun(runIdToOpen, versionId);
    router.push("/results");
  };
  // round 10 (V5): the change-log workbook. No claim to post first: the server records the export (its chain entry and
  // the term's export row) before it answers, so a refused record means no data and no file
  const downloadChangeLog = () =>
    act("change-log", async () => {
      const data = await api.getChangeLog(term.id);
      await saveXlsx(`change_log_${slug(term.name)}.xlsx`, changeLogSheets(data));
      return `Downloaded the change log: ${data.versions.length} versions, ${data.changes.length} change rows${data.truncated ? " (a cap was hit; its About sheet says which)" : ""}.`;
    });
  // the claim first, as for every file the browser builds (round 6 §3.1); a term with no run has no log to save
  const exportLog = () =>
    act("log-csv", async () => {
      if (!auditRef || !log) return;
      await api.claimThenBuild(
        () => record({ ...auditRef, action: "export", file: "term_log.csv" }),
        () => saveCsv(`${DATA_MODE_FILE_PREFIX[dataModeOf(term.dataMode)]}term_log_${slug(term.name)}.csv`, LOG_CSV_HEADER, logCsvRows(logRows.map((r) => r.v), logRuns, log.versions)),
      );
    });
  // round 8 (F10): every workbook this page builds carries the term's data-mode prefix (DEMO_, TEST_), in one place
  const saveXlsx = (name: string, sheets: Parameters<typeof saveWorkbook>[1]) => saveWorkbook(`${DATA_MODE_FILE_PREFIX[dataModeOf(term.dataMode)]}${name}`, sheets);
  // round 6 §3.1: the browser builds these files, so each claim is recorded FIRST; no record, no file
  const exportAudit = () =>
    act("audit-xlsx", async () => {
      const build = () =>
        saveXlsx(`audit_${slug(term.name)}.xlsx`, [
          {
            name: "Audit",
            header: ["ts", "actor", "action", "student", "course", "from", "to", "change", "reason"],
            rows: rows.map(({ e, label, change, detail }) => [
              e.ts,
              e.actor,
              label,
              e.student,
              e.course,
              e.from,
              e.to,
              change,
              e.reason ?? detail,
            ]),
          },
        ]);
      // a term with no run yet has nothing to name in the claim (the server's claim needs a run and version)
      if (auditRef) await api.claimThenBuild(() => record({ ...auditRef, action: "export", file: "audit.xlsx" }), build);
      else await build();
    });

  // round 10 (V1): the name has both versions too, so a version's own changes and a compare of two runs are told apart
  const diffCsv = (c: CompareResult) =>
    act("diff-xlsx", async () => {
      await api.claimThenBuild(
        () => record({ runId: c.b.runId, versionId: c.b.versionId, action: "export", file: "diff.xlsx" }),
        () =>
          saveXlsx(`diff_run${c.a.runNumber}v${c.a.versionNumber}_run${c.b.runNumber}v${c.b.versionNumber}_${slug(term.name)}.xlsx`, [
            {
              name: "Diff",
              header: ["andrew_id", "course", "before", "after"],
              rows: c.changes.map((x) => [x.andrewId, x.course, x.before, x.after]),
            },
          ]),
      );
    });

  // ---- render ----
  const metricTable = (a: Summary | undefined, b: Summary | undefined, ha: string, hb: string) => (
    <RuledTable
      caption="Metrics compared"
      tight
      rows={METRICS}
      rowKey={(x) => x.key}
      columns={[
        { key: "label", header: "Metric" },
        { key: "a", header: ha, num: true, mono: true, render: (x) => a?.[x.key] ?? "—" },
        { key: "b", header: hb, num: true, mono: true, render: (x) => <strong>{b?.[x.key] ?? "—"}</strong> },
        {
          key: "d",
          header: "Change",
          num: true,
          mono: true,
          render: (x) => {
            if (!a || !b) return "—";
            // PR 3 (2026-11-10): a spread is compared only with one of the same measure (a run saved before PR 3 measured
            // something else), so a change in meaning never reads as better or worse
            if (x.key === "maxSectionSpread" && !sameSpreadMeasure(a, b)) return <span className="faint" title="The two runs measure the spread differently, so the figures are not comparable">not comparable</span>;
            const d = Math.round((b[x.key] - a[x.key]) * 100) / 100;
            if (d === 0) return <span className="faint">=</span>;
            const text = d < 0 ? `−${-d}` : `+${d}`;
            if (!x.better) return text;
            return (
              <span className={cx("strong", d < 0 ? "tone-ok" : "tone-warn")}>
                {text}
                <span className="sr-only">{d < 0 ? " (better)" : " (worse)"}</span>
              </span>
            );
          },
        },
      ]}
    />
  );

  return (
    <>
      {loadError && <Notice tone="bad">{loadError}</Notice>}

      <Panel
        flush
        title={`Runs · ${term.name}`}
        actions={
          <p className="small muted">
            Select two runs to compare · restoring creates a new draft, nothing is overwritten
          </p>
        }
      >
        <RuledTable
          caption={`Runs in ${term.name}`}
          tight
          rows={runs ?? []}
          rowKey={(r) => r.id}
          rowClassName={(r) => (sel.some((x) => x.id === r.id) ? s.marked : undefined)}
          empty={runs ? "No runs in this term yet." : "Loading runs…"}
          columns={[
            {
              key: "pick",
              header: <span className="sr-only">Compare</span>,
              width: 36,
              render: (r) => (
                <input
                  type="checkbox"
                  checked={sel.some((x) => x.id === r.id)}
                  onChange={() => toggle(r.id)}
                  aria-label={`Compare Run #${r.number}`}
                />
              ),
            },
            { key: "number", header: "Run", mono: true, render: (r) => <strong>#{r.number}</strong> },
            { key: "when", header: "When", className: "nowrap", render: (r) => when(r.createdAt) },
            {
              key: "label",
              header: "Label",
              render: (r) => (
                <>
                  {r.label || <span className="muted">—</span>}{" "}
                  {r.kind !== "engine" && (
                    <span className="tag">{{ reimport: "Imported edited sheet", baseline: "Stored schedule", restore: "Restored", withdrawals: "Withdrawals" }[r.kind]}</span>
                  )}
                </>
              ),
            },
            { key: "programs", header: "Programs", render: (r) => programsText(r.programs) },
            { key: "by", header: "By", render: (r) => <span title={r.createdBy}>{who(r.createdBy)}</span> },
            { key: "conflicts", header: "Conflicts", num: true, mono: true, render: (r) => r.summary.hardConflicts },
            { key: "unplaced", header: "Needs attention", num: true, mono: true, render: (r) => r.summary.unplaced },
            {
              key: "spread",
              header: "Spread",
              num: true,
              mono: true,
              render: (r) => (
                <>
                  <span className={cx(!oldSpreadMeasure(r.summary) && r.summary.maxSectionSpread > SPREAD_OK && "tone-warn strong")}>
                    {r.summary.maxSectionSpread}
                  </span>
                  {oldMeasureMark(r.summary)}
                </>
              ),
            },
            {
              key: "long",
              header: "Long days",
              num: true,
              mono: true,
              render: (r) => r.summary.studentsWithLongDays,
            },
            { key: "status", header: "Status", render: (r) => runStamp(r, term.headRunId) },
            {
              key: "actions",
              header: <span className="sr-only">Actions</span>,
              render: (r) => (
                <div className={s.rowActions}>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-expanded={openRunId === r.id}
                    aria-controls="run-versions"
                    onClick={() => {
                      setOpenRunId(openRunId === r.id ? null : r.id);
                      setChangesOf(null);
                    }}
                  >
                    Versions ({r.versionCounter})
                  </Button>
                  <IfCanEdit>
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={RotateCcw}
                      disabled={!!busy || !open || r.id === term.headRunId}
                      title={r.id === term.headRunId ? "This is already the working run" : undefined}
                      aria-label={`Restore Run #${r.number} as a new draft run`}
                      onClick={() => setRestoring({ run: r })}
                    >
                      Restore
                    </Button>
                  </IfCanEdit>
                </div>
              ),
            },
          ]}
        />
      </Panel>

      {openRun && (
        <Panel
          id="run-versions"
          flush
          eyebrow="Version history"
          title={`Run #${openRun.number} · ${openRun.label || "versions"}`}
          actions={
            <Button size="sm" variant="ghost" onClick={() => setOpenRunId(null)}>
              Close
            </Button>
          }
        >
          <RuledTable
            caption={`Versions of Run #${openRun.number}`}
            tight
            rows={vlist ?? []}
            rowKey={(v) => v.id}
            empty={vlist ? "No versions." : "Loading versions…"}
            columns={[
              { key: "n", header: "Version", mono: true, render: (v) => <strong>v{v.number}</strong> },
              { key: "when", header: "When", className: "nowrap", render: (v) => when(v.createdAt) },
              { key: "who", header: "Who", render: (v) => <span title={v.actor}>{who(v.actor)}</span> },
              {
                key: "kind",
                header: "What",
                render: (v) => (
                  <span className={s.stamps}>
                    <span className="tag">{versionKindWords(v, VERSION_KIND_WORDS)}</span>
                    {/* round 10 (V6): an approved change saved on the FINAL run (A9) */}
                    {v.amendsFinal && <span className="tag">{FINAL_AMENDED}</span>}
                  </span>
                ),
              },
              {
                key: "change",
                header: "Change",
                render: (v) => {
                  const rows = v.changes?.length ? v.changes : v.change ? [v.change] : null;
                  if (rows?.length) {
                    const text = describeBatchChanges(rows);
                    return text ? <span>{text}</span> : <span className="muted">—</span>;
                  }
                  if (v.fromVersionId) return `copy of v${vlist?.find((x) => x.id === v.fromVersionId)?.number ?? "?"}`;
                  return <span className="muted">{v.kind === "engine" ? "Engine result" : v.kind === "batch" ? (v.via === "ask" ? "Ask" : "—") : "Imported sheet"}</span>;
                },
              },
              { key: "reason", header: "Reason", render: (v) => v.reason || <span className="muted">—</span> },
              { key: "unplaced", header: "Needs attention", num: true, mono: true, render: (v) => v.summary.unplaced },
              {
                key: "spread",
                header: "Spread",
                num: true,
                mono: true,
                render: (v) => (
                  <>
                    {v.summary.maxSectionSpread}
                    {oldMeasureMark(v.summary)}
                  </>
                ),
              },
              {
                key: "act",
                header: <span className="sr-only">Actions</span>,
                render: (v) => (
                  <div className={s.rowActions}>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-expanded={changesOf === v.id}
                      aria-controls="version-changes"
                      aria-label={`Changes in version ${v.number} of Run #${openRun.number}`}
                      onClick={() => setChangesOf(changesOf === v.id ? null : v.id)}
                    >
                      Changes
                    </Button>
                    {/* round 10 (V2): any version opens on Results; an older one read only, its files built on Export */}
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Open version ${v.number} of Run #${openRun.number}`}
                      onClick={() => openVersion(openRun.id, v.id)}
                    >
                      Open
                    </Button>
                    {v.id === openRun.headVersionId ? (
                      <Chip tone="info">Current</Chip>
                    ) : (
                      <IfCanEdit>
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={RotateCcw}
                          disabled={!!busy || !open || openRun.id === term.finalRunId}
                          aria-label={`Restore version ${v.number} of Run #${openRun.number}`}
                          onClick={() => setRestoring({ run: openRun, version: v })}
                        >
                          Restore this version
                        </Button>
                      </IfCanEdit>
                    )}
                    {canBranch(openRun, v) && (
                      <IfCanEdit>
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={GitBranch}
                          disabled={!!busy}
                          aria-label={`New draft from version ${v.number} of Run #${openRun.number}`}
                          onClick={() => setRestoring({ run: openRun, version: v, draft: true })}
                        >
                          New draft from this version
                        </Button>
                      </IfCanEdit>
                    )}
                    {/* round 8: an Ask plan of the working run is undone later, row by row, while nothing has undone it */}
                    {v.via === "ask" && !!v.changes?.length && !v.revertOf && openRun.id === term.headRunId && !undoneAsk.has(v.id) && (
                      <IfCanEdit>
                        <AskUndoButton
                          termId={term.id}
                          versionId={v.id}
                          versionNumber={v.number}
                          rows={v.changes.length}
                          label="Undo this Ask change"
                          disabled={!!busy || !open}
                          onDone={(res) =>
                            act(`ask-undo-${v.id}`, async () => {
                              ownWrite(res.versionId);
                              if (openRun.id === runId) setRun(openRun.id, res.versionId);
                              await refreshTerms();
                              reload();
                              const left = res.left.map((l) => `${l.student} ${l.course}: ${l.reason}`).join("; ");
                              return `${undoneLine(res, v.changes?.length ?? 0)}${left ? ` Left as they are: ${left}.` : ""}`;
                            })
                          }
                        />
                      </IfCanEdit>
                    )}
                  </div>
                ),
              },
            ]}
          />
          {changesV && (
            <div id="version-changes" className={cx("stack-sm", s.versionChanges)}>
              <h3 className="small strong">
                Changes in v{changesV.number}
                {changesParent ? ` · against ${changesParent.runId === openRun.id ? "" : `Run ${runNo(changesParent.runId)} `}${changes?.data ? `v${changes.data.a.versionNumber}` : "the version before"}` : ""}
              </h3>
              {!changesParent ? (
                <p className="small muted">
                  The term&apos;s first build has nothing before it to compare with: {changesV.diffCounts.added} placements made.
                </p>
              ) : changes?.error ? (
                <Notice tone="bad">{changes.error}</Notice>
              ) : !changes?.data ? (
                <p className="small muted" role="status">
                  Comparing…
                </p>
              ) : (
                <>
                  <p className="small">
                    <strong>
                      {changes.data.changes.length} {changes.data.changes.length === 1 ? "placement" : "placements"}
                    </strong>{" "}
                    changed for{" "}
                    <strong>
                      {changes.data.counts.studentsChanged} {changes.data.counts.studentsChanged === 1 ? "student" : "students"}
                    </strong>
                    {changesV.kind === "lock" || changesV.kind === "unlock" ? " · a lock changes only whether a re-run keeps the section" : ""}
                  </p>
                  <RuledTable
                    caption={`Changes in v${changesV.number} of Run #${openRun.number}`}
                    tight
                    maxHeight={320}
                    rows={changes.data.changes}
                    rowKey={(c) => `${c.andrewId}/${c.course}`}
                    empty="No placement changed."
                    columns={[
                      { key: "andrewId", header: "Student", mono: true },
                      { key: "course", header: "Course", mono: true },
                      { key: "before", header: "Before", mono: true, render: (c) => short(c.before, c.course) },
                      { key: "after", header: "After", mono: true, render: (c) => <strong>{short(c.after, c.course)}</strong> },
                    ]}
                  />
                  <IfCanDownload>
                    <div className="cluster">
                      <Button size="sm" icon={Download} disabled={!!busy || !changes.data.changes.length} onClick={() => diffCsv(changes.data!)}>
                        Changes (.xlsx)
                      </Button>
                    </div>
                  </IfCanDownload>
                </>
              )}
            </div>
          )}
        </Panel>
      )}

      <TermDocuments term={term} />

      <div className={s.lower}>
        {cmpTerm ? (
          <Panel
            id="compare"
            title={`Compare ${cmpTerm.name} → ${term.name}`}
            actions={
              <Button size="sm" variant="ghost" onClick={clearCmpTerm}>
                Back to runs
              </Button>
            }
          >
            <div className="stack-sm">
              {metricTable(cmpTerm.headRun?.summary, term.headRun?.summary, cmpTerm.name, term.name)}
              <p className="small muted">
                Each term has its own students, so only the totals of each term&apos;s head run compare; there is no
                per-student diff across terms. &ldquo;Over the max&rdquo; is each head run&apos;s stored figure: since
                2026-11-05 a section past its own max and a room past its seats count once each; a run saved before then
                counted every section of an over-full room.
              </p>
            </div>
          </Panel>
        ) : (
          <Panel
            id="compare"
            title={pair.length === 2 ? `Compare Run #${pair[0].number} → Run #${pair[1].number}` : "Compare runs"}
          >
            {pair.length < 2 ? (
              <p className="muted">Tick two runs above (or one run to compare it with the working run).</p>
            ) : result?.error ? (
              <Notice tone="bad">{result.error}</Notice>
            ) : !result?.data ? (
              <p className="muted" role="status">
                Comparing…
              </p>
            ) : (
              <div className="stack-sm">
                {metricTable(
                  result.data.a.summary,
                  result.data.b.summary,
                  `#${result.data.a.runNumber}`,
                  `#${result.data.b.runNumber}`,
                )}
                <p className="small muted">
                  &ldquo;Over the max&rdquo; is counted again for both runs with today&apos;s rule (a section past its own
                  max, a room past its seats, once each), whatever their stored summaries say.
                </p>
                <p className="small">
                  <strong>
                    {result.data.counts.studentsChanged}{" "}
                    {result.data.counts.studentsChanged === 1 ? "student" : "students"}
                  </strong>{" "}
                  changed sections ·{" "}
                  <strong>
                    {result.data.counts.studentsLostCourse}{" "}
                    {result.data.counts.studentsLostCourse === 1 ? "student" : "students"}
                  </strong>{" "}
                  lost a course
                </p>
                {/* round 9 (production label rule): the lock count is for whoever traces a problem */}
                <RunDetails>
                  {result.data.counts.keptLocks} {result.data.counts.keptLocks === 1 ? "locked placement" : "locked placements"} kept
                </RunDetails>
                <div className="cluster">
                  <Button
                    size="sm"
                    aria-expanded={showChanges}
                    aria-controls="compare-changes"
                    onClick={() => setShowChanges(!showChanges)}
                  >
                    {showChanges ? "Hide" : "View"} {result.data.changes.length} changes
                  </Button>
                  <IfCanDownload>
                    <Button size="sm" icon={Download} disabled={!!busy} onClick={() => diffCsv(result.data!)}>
                      Diff (.xlsx)
                    </Button>
                  </IfCanDownload>
                </div>
                {showChanges && (
                  <div id="compare-changes">
                    <RuledTable
                      caption="Changed placements"
                      tight
                      maxHeight={320}
                      rows={result.data.changes}
                      rowKey={(c) => `${c.andrewId}/${c.course}`}
                      empty="No placement changed."
                      columns={[
                        { key: "andrewId", header: "Student", mono: true },
                        { key: "course", header: "Course", mono: true },
                        { key: "before", header: "Before", mono: true, render: (c) => short(c.before, c.course) },
                        {
                          key: "after",
                          header: "After",
                          mono: true,
                          render: (c) => <strong>{short(c.after, c.course)}</strong>,
                        },
                      ]}
                    />
                  </div>
                )}
              </div>
            )}
          </Panel>
        )}

        <div className="stack-sm">
          <div role="tablist" aria-label="Term activity" className={s.tabs}>
            <button type="button" role="tab" id="tab-audit" aria-selected={tab === "audit"} aria-controls="audit" className={cx(s.tab, tab === "audit" && s.tabOn)} onClick={() => setTab("audit")}>
              Audit log
            </button>
            <button type="button" role="tab" id="tab-log" aria-selected={tab === "log"} aria-controls="version-log" className={cx(s.tab, tab === "log" && s.tabOn)} onClick={() => setTab("log")}>
              Version log
            </button>
          </div>
          {tab === "log" ? (
            <div role="tabpanel" aria-labelledby="tab-log">
              <Panel
                id="version-log"
                flush
                title={
                  <>
                    Version log <Chip tone="outline">Every run and version, newest first</Chip>
                  </>
                }
                actions={
                  <>
                    <span className={s.search}>
                      <Search size={14} aria-hidden />
                      <input
                        type="search"
                        className="input"
                        placeholder="Filter by who, what, reason"
                        aria-label="Filter the version log by who, what or reason"
                        value={logQ}
                        onChange={(e) => setLogQ(e.target.value)}
                      />
                    </span>
                    <select className="input" aria-label="Versions of" value={logRunId} onChange={(e) => setLogRunId(e.target.value)}>
                      <option value="">Every run</option>
                      {(log?.runs ?? []).map((r) => (
                        <option key={r.id} value={r.id}>
                          Run #{r.number}
                        </option>
                      ))}
                    </select>
                    <IfCanDownload>
                      <Button size="sm" icon={Download} disabled={!!busy || !logRows.length || !auditRef} onClick={exportLog}>
                        Log (.csv)
                      </Button>
                      <Button size="sm" icon={Download} disabled={!!busy || !auditRef} onClick={downloadChangeLog}>
                        {busy === "change-log" ? "Making the change log…" : "Change log (.xlsx)"}
                      </Button>
                    </IfCanDownload>
                  </>
                }
              >
                {logError && <Notice tone="bad">{logError}</Notice>}
                <RuledTable
                  caption={`Version log for ${term.name}`}
                  tight
                  maxHeight={560}
                  rows={logRows}
                  rowKey={(r) => `${r.v.runId}/${r.v.id}`}
                  empty={log ? (logQ || logRunId ? "No version matches that filter." : "No runs in this term yet.") : "Loading the version log…"}
                  columns={[
                    { key: "when", header: "When", className: "nowrap", render: (r) => <span className="faint">{when(r.v.createdAt)}</span> },
                    { key: "run", header: "Run", mono: true, render: (r) => `#${r.v.runNumber}` },
                    { key: "n", header: "Version", mono: true, render: (r) => <strong>v{r.v.number}</strong> },
                    {
                      key: "what",
                      header: "What",
                      render: (r) => (
                        <span className={s.stamps}>
                          <span className="tag">{r.what}</span>
                          {r.v.amendsFinal && <span className="tag">{FINAL_AMENDED}</span>}
                        </span>
                      ),
                    },
                    { key: "who", header: "Who", render: (r) => <span title={r.v.actor}>{who(r.v.actor)}</span> },
                    { key: "from", header: "Made from", mono: true, render: (r) => r.from },
                    { key: "counts", header: "Changes", render: (r) => <span className="small">{countsWords(r.v.diffCounts)}</span> },
                    { key: "reason", header: "Reason", render: (r) => r.v.reason || <span className="muted">—</span> },
                    {
                      key: "open",
                      header: <span className="sr-only">Open</span>,
                      render: (r) => (
                        <Button size="sm" variant="ghost" aria-label={`Open version ${r.v.number} of Run #${r.v.runNumber}`} onClick={() => openVersion(r.v.runId, r.v.id)}>
                          Open
                        </Button>
                      ),
                    },
                  ]}
                />
                <p className={cx("tiny muted", s.auditFoot)}>
                  {log ? `${logRows.length} of ${log.versions.length} versions shown` : ""}
                  {log?.nextBefore && (
                    <>
                      {" · "}
                      <Button size="sm" variant="ghost" disabled={!!busy} onClick={loadOlder}>
                        {busy === "log-older" ? "Loading…" : "Load older"}
                      </Button>
                    </>
                  )}
                  {log?.truncated && !log.nextBefore ? " · only the newest 30 runs are listed; Compare reaches the older ones" : ""}
                  {" · "}Open shows a version read only; its files are built on Export.
                </p>
              </Panel>
            </div>
          ) : (
          <div role="tabpanel" aria-labelledby="tab-audit">
            <Panel
              id="audit"
              flush
              title={
                <>
                  Audit log{" "}
                  <Chip tone="outline">Entries can&apos;t be edited</Chip>
                </>
              }
              actions={
                <>
                  <span className={s.search}>
                    <Search size={14} aria-hidden />
                    <input
                      type="search"
                      className="input"
                      placeholder="Filter by ID, user, action"
                      aria-label="Filter the audit log by ID, user or action"
                      value={q}
                      onChange={(e) => setQ(e.target.value)}
                    />
                  </span>
                  <select className="input" aria-label="Show events by" value={byWhom} onChange={(e) => setByWhom(e.target.value as AuditWho)}>
                    <option value="all">Everyone</option>
                    <option value="advisor">Advisors</option>
                    <option value="staff">Staff</option>
                  </select>
                  <select className="input" aria-label="Which events" value={which} onChange={(e) => setWhich(e.target.value as "all" | "settings")}>
                    <option value="all">All events</option>
                    <option value="settings">Settings changes</option>
                  </select>
                  <IfCanDownload>
                    <Button size="sm" icon={Download} disabled={!!busy || !rows.length} onClick={exportAudit}>
                      Export Excel
                    </Button>
                  </IfCanDownload>
                </>
              }
            >
              <RuledTable
                caption={`Audit log for ${term.name}`}
                tight
                maxHeight={560}
                rows={rows}
                rowKey={(r) => r.e.id}
                empty={
                  events ? (q || byWhom !== "all" || which !== "all" ? "No event matches that filter." : "Nothing recorded yet.") : "Loading the audit log…"
                }
                columns={[
                  {
                    key: "when",
                    header: "When",
                    className: "nowrap",
                    render: (r) => <span className="faint">{when(r.e.ts)}</span>,
                  },
                  { key: "who", header: "Who", render: (r) => <span title={r.e.actor}>{who(r.e.actor)}</span> },
                  { key: "action", header: "Action", render: (r) => <span className="tag">{r.label}</span> },
                  { key: "student", header: "Student", mono: true, render: (r) => r.e.student ?? "—" },
                  { key: "course", header: "Course", mono: true, render: (r) => r.e.course ?? "—" },
                  { key: "change", header: "Change", render: (r) => <strong>{r.change || "—"}</strong> },
                  {
                    key: "reason",
                    header: "Reason",
                    render: (r) => r.e.reason ?? <span className="muted">{r.detail || "—"}</span>,
                  },
                ]}
              />
              <p className={cx("tiny muted", s.auditFoot)}>
                {events ? `${rows.length} of ${events.length} events shown` : ""}
                {truncated
                  ? " · only the newest 10,000 server events and 2,000 browser-recorded ones are loaded (the rest stay in" +
                    " Firestore); Export Excel covers what is shown"
                  : ""}
                {" · "}Exports, copies, acknowledgements and “sent” marks are recorded by the browser.
              </p>
            </Panel>
          </div>
          )}
        </div>
      </div>

      <ReasonDialog
        open={restoring !== null}
        title={
          restoring?.draft && restoring.version
            ? `New draft from v${restoring.version.number} of Run #${restoring.run.number}`
            : restoring?.version
              ? `Restore v${restoring.version.number} of Run #${restoring.run.number}`
              : `Restore Run #${restoring?.run.number ?? ""}`
        }
        confirmLabel={restoring?.draft ? "Start the new draft" : restoring?.version ? "Restore this version" : "Restore as a new run"}
        onClose={() => setRestoring(null)}
        onConfirm={async (reason) => {
          if (!restoring) return;
          const { run: r, version: v, draft } = restoring;
          setRestoring(null); // the outcome shows in the banner at the top of the page
          await (v && draft ? draftFrom(r, v, reason) : v ? restoreVersion(r, v, reason) : restoreRun(r, reason));
        }}
      >
        <p className="small muted">
          {restoring?.draft && restoring.version
            ? `Creates Run #${term.runCounter + 1} as a draft copy of v${restoring.version.number} of Run #${restoring.run.number}, which stays as it is.${term.status === "final" ? " The term opens again; the FINAL run stays final until the new draft is marked final in its place." : ""}`
            : restoring?.version
              ? `It becomes v${restoring.run.versionCounter + 1} of Run #${restoring.run.number}; every version in between stays and can be restored later.`
              : `Creates Run #${term.runCounter + 1} as a draft copy of Run #${restoring?.run.number ?? ""}, which stays as it is.`}
        </p>
      </ReasonDialog>
      {roomDialog}
    </>
  );
}

/** The documents filed for one term under Files (GET /api/files?termId): the school workbooks as uploaded, every
 *  Build's and Export's outputs, and files added by hand, newest first, with the FINAL mark on the final run's files.
 *  Download and Delete are the Files page's; the Add-a-file form is fixed to this term. */
function TermDocuments({ term }: { term: TermWithHead }) {
  const [files, setFiles] = useState<ArchiveFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const { downloading, downloadFile } = useFileDownload(setError);
  const { remove, dialog: deleteDialog } = useDeleteFile({
    onDeleted: (f) => {
      setFiles((cur) => (cur ?? []).filter((x) => x.id !== f.id));
      setError(null);
      setNote(`Deleted ${f.filename}.`);
    },
    onError: setError,
  });

  useEffect(() => {
    let live = true;
    api.listFiles({ termId: term.id }).then(
      (r) => live && setFiles(r.files),
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [term.id]);

  const finalRunId = finalRunIdOf(term);
  const rows = useMemo(() => (files ?? []).slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [files]);
  const programs = useMemo(
    () => [...new Set([ALL_PROGRAMS, SHARED_INPUTS, ...term.programs.map((p) => p.name)])].sort((a, b) => a.localeCompare(b)),
    [term.programs],
  );

  return (
    <Panel
      title={`Documents · ${term.name}`}
      actions={
        <span className="small muted">{files ? `${rows.length} document${rows.length === 1 ? "" : "s"}` : "Loading…"}</span>
      }
    >
      <div className="stack-sm">
        <div aria-live="polite" className="stack-sm">
          {error && <Notice tone="bad">{error}</Notice>}
          {note && <Notice tone="ok">{note}</Notice>}
        </div>
        <p className="tiny muted">
          Everything filed for this term under Files, newest first. {ARCHIVE_PRIVACY_LINE}
        </p>
        {files && !rows.length && (
          <p className="small muted">
            No documents for this term yet. Convert files the school workbooks on Upload; Build and Export file their
            outputs.
          </p>
        )}
        {rows.length > 0 && (
          <FileList>
            {rows.map((f) => (
              <FileRow
                key={f.id}
                file={f}
                label={friendlyFileName(f, term.name)} // round 9 (QA U16): the full name on hover
                final={!!f.runId && f.runId === finalRunId}
                showSource
                downloading={downloading === f.id}
                disabled={!!downloading}
                onDownload={() => void downloadFile(f)}
                onDelete={() => void remove(f)}
              />
            ))}
          </FileList>
        )}
        <IfCanEdit>
          <details className={s.addFile}>
            <summary className="small">Add a file to {term.name}</summary>
            <AddFileForm
              term={term}
              programs={programs}
              compact
              onFiled={(saved) => {
                setFiles((cur) => [saved, ...(cur ?? [])]);
                setError(null);
              }}
            />
          </details>
        </IfCanEdit>
      </div>
      {deleteDialog}
    </Panel>
  );
}

/**
 * Round 5: who changed someone's sharing permissions (Can edit / Read only, Allow download/export), as sentences. Admins
 * see their workspaces' advisors (the Advisors log); a super admin also sees staff (the Access log). Loaded only when
 * opened, so History costs nothing extra until then.
 */
function PermissionChanges({ superAdmin }: { superAdmin: boolean }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<AccessLogEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open || rows) return;
    let live = true;
    Promise.all([api.getAdvisors().then((r) => r.log), superAdmin ? api.getAccess().then((r) => r.log) : Promise.resolve([] as AccessLogEntry[])]).then(
      ([advisors, staff]) => {
        if (!live) return;
        const byId = new Map([...advisors, ...staff].filter((l) => l.action === "permissions_changed").map((l) => [l.id, l]));
        setRows([...byId.values()].sort((a, b) => b.ts.localeCompare(a.ts)));
      },
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [open, rows, superAdmin]);
  return (
    <Panel title="Permission changes" eyebrow="Can edit / Read only and downloads · newest first">
      <details onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary className="small">Show who changed whose permissions</summary>
        {error && <Notice tone="bad">{error}</Notice>}
        {!rows && !error && open && <p className="small muted">Loading…</p>}
        {rows && !rows.length && <p className="small muted">No permission changes yet.</p>}
        {rows && rows.length > 0 && (
          <ul className="small" style={{ margin: "8px 0", paddingLeft: 18 }}>
            {rows.map((l) => (
              <li key={l.id}>
                {permissionsSentence(l, who)} · <span className="muted">{when(l.ts)}</span>
              </li>
            ))}
          </ul>
        )}
      </details>
    </Panel>
  );
}
