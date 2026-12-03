"use client";
// Upload › Store this year's schedule (plan A5, A6). The section cells of the Master sheet's Students tab, read by
// Convert (prepare.ts schedule memory), or the rows of a separate schedule sheet read here in the browser (a long table
// with a column pick, or S3-style rosters with one sheet per section; the readers are in schedule-sheet.ts), become
// this term's one FINAL run of kind baseline: step 1 checks and saves the files (the page's own validate and
// saveDatasetFrom) and asks the engine's `reimport` to match every row to a student and a section (conflicts kept and
// reported, nothing invented); step 2 shows what the sheet holds and stores it with createRun → patchRun(final), then
// files the run's outputs the way a Build does. Nothing is built, nothing is changed. From a schedule sheet only the
// three mapped columns leave the browser, as the CSV `assignmentsCsv` builds from the rows.
import { useState } from "react";
import { useApp } from "@/components/AppProvider";
import { useConfirm } from "@/components/ConfirmDialog";
import { Button, Chip, Field, LedgerFigure, LedgerFigures, Notice, Panel, cx } from "@/components/ui";
import { managesWorkspace, MARK_FINAL_BY_ADMIN, MARK_FINAL_NOT_MANAGED, publishesToAdvisors } from "@/lib/advisor-publish";
import * as api from "@/lib/api";
import { cutWhole } from "@/lib/choices";
import { hasRole } from "@/lib/roles";
import { errorText } from "@/lib/files";
import {
  assignmentsCsv,
  groupRejected,
  rosterSectionKey,
  scheduleCsvName,
  scheduleRowsFromRosters,
  scheduleRowsFromTable,
  suggestScheduleMapping,
  type ScheduleMapping,
} from "@/lib/schedule-sheet";
import {
  SETTINGS_DEFAULTS,
  type Dataset,
  type ReimportResult,
  type ScheduleRow,
  type Settings,
  type TermWithHead,
  type ValidateResult,
} from "@/lib/types";
import { colLetter, isXlsx, listSheetNames, openXlsx, type Xlsx } from "@/lib/xlsx";
import { b64, parseCsv } from "./csv";
import type { Prepared } from "./prepare";
import s from "./StoreSchedulePanel.module.css";

/** The label every stored year's run carries (History, Results and the dashboard show it). */
export const STORED_RUN_LABEL = "Stored from the Master sheet";
/** The label when the rows came from a separate schedule sheet instead of the Master sheet's grid. */
export const STORED_FROM_SHEET_LABEL = "Stored from a schedule sheet";
const TITLE = "Store this year's schedule";
const SUMMARY = "Already have this term's sections in the Master sheet? Store them instead of building";
const EXPLAINER =
  "The Students tab already says which section each student ended up in. Store it as this term's schedule and mark it final: nothing is built and nothing is changed. Conflicts and courses without a section are recorded as they were.";
const SHEET_SUMMARY = "Or use a schedule sheet";
const SHEET_EXPLAINER =
  "A sheet of this term's schedule in one of two shapes: a table with one row per student and course (Andrew ID, course, section), or one sheet per section listing its students' Andrew IDs, as Student Services Suite rosters come. The term's school workbooks are still checked and saved first. From the sheet only the Andrew IDs, course numbers and section keys leave the browser.";
const SHEET_ACCEPT = ".xlsx,.xlsm,.csv";
const PICK_LABELS: Record<keyof ScheduleMapping, string> = { andrewId: "Andrew ID", course: "Course", section: "Section" };
const SKIP_WHY = "a blank Andrew ID, course or section, or a second row for the same student and course";
const SHOWN = 50;
/** How many ignored sheets the rosters note names. */
const NAMED = 4;
const plural = (n: number, w: string) => `${n.toLocaleString()} ${w}${n === 1 ? "" : "s"}`;

interface Checked {
  re: ReimportResult;
  datasetId: string;
  dataset: Dataset;
  settings: Settings;
  /** The rows the check was run for (Convert's or the chosen sheet's): a new Convert or sheet makes the review stale. */
  rows: readonly ScheduleRow[];
  /** The run label: which source the rows came from. */
  label: string;
}

/** Rows read from a schedule sheet in this browser; while chosen they replace Convert's rows. */
interface SheetRows {
  /** The file's name: the CSV the engine reads is named after it. */
  name: string;
  rows: ScheduleRow[];
  /** What was read and what was left out, in plain words (no leading capital, no full stop). */
  note: string;
}

/** A long table waiting for its column pick. */
interface PendingTable {
  name: string;
  headers: string[];
  rows: string[][];
  map: ScheduleMapping;
}

/** A worksheet as its first row (the header) and the rows below it, holes as "". */
function tableOf(book: Xlsx): { headers: string[]; rows: string[][] } {
  const [headers = [], ...rows] = book.table().map((r) => Array.from(r.cells, (c) => c ?? ""));
  return { headers, rows };
}

/** All three roles picked, each its own column. */
function picked(map: ScheduleMapping): boolean {
  const cols = [map.andrewId, map.course, map.section];
  return cols.every((c) => c !== null) && new Set(cols).size === 3;
}

/** "3 section sheets found (2 other sheets ignored: Index, Cover)". */
function rostersNote(found: number, skipped: readonly string[]): string {
  if (!skipped.length) return `${plural(found, "section sheet")} found`;
  const names = skipped.slice(0, NAMED).join(", ") + (skipped.length > NAMED ? ", …" : "");
  return `${plural(found, "section sheet")} found (${plural(skipped.length, "other sheet")} ignored: ${names})`;
}

/** Reads a schedule sheet in the browser. A .csv is a long table (its first row the header). An .xlsx with any sheet
 *  named like a section key is rosters: every such sheet is read, the rest ignored by name. Any other .xlsx is a long
 *  table from its "Assignments" sheet (the app's own export) or else its first sheet. Rosters give rows at once; a
 *  table waits for the column pick. */
async function readScheduleSheet(file: File): Promise<{ sheet: SheetRows } | { pending: PendingTable }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (/\.csv$/i.test(file.name)) {
    const [headers = [], ...rows] = parseCsv(new TextDecoder().decode(bytes).replace(/^﻿/, ""));
    return { pending: { name: file.name, headers, rows, map: suggestScheduleMapping(headers) } };
  }
  if (!isXlsx(file.name)) throw new Error("save it as .xlsx or .csv first.");
  const names = await listSheetNames(bytes);
  if (names.some((n) => rosterSectionKey(n))) {
    const sheets = await Promise.all(
      names.map(async (name) =>
        rosterSectionKey(name) ? { name, ...tableOf(await openXlsx(bytes, name)) } : { name, headers: [], rows: [] },
      ),
    );
    const read = scheduleRowsFromRosters(sheets);
    return { sheet: { name: file.name, rows: read.rows, note: rostersNote(sheets.length - read.skipped.length, read.skipped) } };
  }
  const { headers, rows } = tableOf(await openXlsx(bytes, names.includes("Assignments") ? "Assignments" : undefined));
  return { pending: { name: file.name, headers, rows, map: suggestScheduleMapping(headers) } };
}

/** The Students tab's section keys the courses tab does not offer, split into those it lists as TBA (no meeting
 *  time, so nobody can be placed there) and those missing altogether (round 8, F16). */
export function splitUnknownSections(
  unknownSections: readonly string[],
  tbaSections: readonly string[],
): { tba: string[]; missing: string[] } {
  const tbaSet = new Set(tbaSections);
  return {
    tba: unknownSections.filter((k) => tbaSet.has(k)),
    missing: unknownSections.filter((k) => !tbaSet.has(k)),
  };
}

/** "; 2 section keys listed as TBA (no meeting time); 1 section key not on the courses tab" */
export function unknownSectionsTail(unknownSections: readonly string[], tbaSections: readonly string[]): string {
  const { tba, missing } = splitUnknownSections(unknownSections, tbaSections);
  const parts: string[] = [];
  if (tba.length) parts.push(`${plural(tba.length, "section key")} listed as TBA (no meeting time)`);
  if (missing.length) parts.push(`${plural(missing.length, "section key")} not on the courses tab`);
  return parts.length ? `; ${parts.join("; ")}` : "";
}

export function StoreSchedulePanel({
  term,
  rows,
  unknownSections,
  tbaSections = [],
  sourceName,
  converted,
  runValidate,
  saveDataset,
  onStored,
  onBusy,
  disabled,
}: {
  term: TermWithHead;
  /** Convert's schedule rows for this term, or null when none are in memory (after a reload). */
  rows: readonly ScheduleRow[] | null;
  /** Section keys the Students tab names that are not on the courses tab (Convert's list). */
  unknownSections: readonly string[];
  /** Of those, the keys the courses tab lists as TBA (no meeting time), when the converter says. */
  tbaSections?: readonly string[];
  /** The Master workbook's file name, for the sheet name and the wording. */
  sourceName: string | null;
  /** A Convert happened in this tab or before a reload: the panel says "Convert again" when the rows are gone. */
  converted: boolean;
  /** The page's validate({ manageBusy: false }). */
  runValidate: () => Promise<{ res: ValidateResult; prepared: Prepared[] } | null>;
  /** The page's saveDatasetFrom (with its "Replace the saved dataset?" confirm). */
  saveDataset: (res: ValidateResult, prepared: Prepared[]) => Promise<{ datasetId: string; dataset: Dataset }>;
  /** After the run is final: refresh the terms, select the run, go to History. */
  onStored: (runId: string, versionId: string) => Promise<void> | void;
  /** The page's busy flag while a step runs (its other buttons wait). */
  onBusy?: (busy: boolean) => void;
  disabled?: boolean;
}) {
  const [step, setStep] = useState<"idle" | "checking" | "storing">("idle");
  const [checked, setChecked] = useState<Checked | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<SheetRows | null>(null);
  const [pending, setPending] = useState<PendingTable | null>(null);
  const [reading, setReading] = useState(false);
  const { confirm, dialog } = useConfirm();
  const { role, workspaces } = useApp();
  // round 10 review: on a term that publishes to advisors, marking final is an admin's who manages the workspace (the
  // run route's rule), so the button waits for one before createRun can leave a stray draft baseline as the head
  const storeBlocked = !publishesToAdvisors(term)
    ? null
    : !hasRole(role, "admin")
      ? MARK_FINAL_BY_ADMIN
      : !managesWorkspace(role, workspaces, term.workspaceId)
        ? MARK_FINAL_NOT_MANAGED
        : null;
  /** The rows step 1 reads: the chosen sheet's, else Convert's. */
  const active: readonly ScheduleRow[] | null = sheet ? sheet.rows : rows;
  const review = checked && active && checked.rows === active ? checked : null;
  const busy = !!disabled || step !== "idle" || reading;
  const students = active ? new Set(active.map((r) => r[0])).size : 0;

  async function check() {
    if (!active?.length) return;
    setError(null);
    setStep("checking");
    onBusy?.(true);
    try {
      const validated = await runValidate();
      if (!validated) throw new Error("Could not check the files. Make sure sections, students, and programs are present.");
      if (!validated.res.ok || !validated.res.dataset) {
        throw new Error(validated.res.errors[0]?.message ?? "Fix the file errors before storing the schedule.");
      }
      const { datasetId, dataset } = await saveDataset(validated.res, validated.prepared);
      const settings: Settings = { ...SETTINGS_DEFAULTS, ...term.settingsDefaults };
      // Every row over an empty schedule: the engine matches each to a student and a section, keeps clashing rows
      // (each clash once in warnings) and lists the required courses the sheet gives no section for.
      const re = await api.engine("reimport", {
        dataset,
        assignments: [],
        unplaced: [],
        settings,
        programs: [],
        keepConflicts: true,
        file: {
          name: scheduleCsvName(sheet ? sheet.name : sourceName),
          data: b64(new TextEncoder().encode(assignmentsCsv(active))),
        },
      });
      setChecked({ re, datasetId, dataset, settings, rows: active, label: sheet ? STORED_FROM_SHEET_LABEL : STORED_RUN_LABEL });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setStep("idle");
      onBusy?.(false);
    }
  }

  async function store() {
    if (!review || storeBlocked) return;
    const { re, datasetId, dataset, settings, label } = review;
    const conflicts = re.warnings.filter((w) => / conflicts with /.test(w.message)).length;
    const ok = await confirm({
      title: `Store ${plural(re.accepted.length, "placement")} as the final schedule of ${term.name}?`,
      body: `${plural(re.proposedUnplaced.length, "required course")} without a section · ${plural(conflicts, "time conflict")} kept · ${plural(re.rejected.length, "row")} not matched.\n\nThe run is marked final at once and its files are filed under Files. Undo final stays available to an admin.`,
      confirmLabel: "Store as final",
      cancelLabel: "Not yet",
    });
    if (!ok) return;
    setError(null);
    setStep("storing");
    onBusy?.(true);
    try {
      const { run, version } = await api.createRun(term.id, {
        kind: "baseline",
        datasetId,
        settings,
        programs: [],
        label,
        baseRunId: term.headRunId ?? null,
        source: null,
        assignments: re.proposedAssignments,
        unplaced: re.proposedUnplaced,
        summary: re.summary,
        // round 8: each cut before a character, never inside an emoji (store.ts createRun keeps an older tab's cut)
        warnings: re.warnings.slice(0, 5000).map((w) => cutWhole(`${w.row ? `Row ${w.row}: ` : ""}${w.message}`, 300)),
        reimport: { filename: re.filename, applied: re.accepted.length, rejected: re.rejected.length },
      });
      await api.patchRun(term.id, run.id, { status: "final", baseVersionId: version.id });
      // The same filing a Build does (schedule, rosters, advisor workbooks, section capacity under Files), best effort.
      void import("@/lib/auto-archive")
        .then(({ archiveRunInBackground }) =>
          archiveRunInBackground({
            term,
            dataset,
            runId: run.id,
            versionId: version.id,
            assignments: re.proposedAssignments,
            unplaced: re.proposedUnplaced,
            settings,
            programs: [],
            datasetId,
            runMeta: { term: term.name, number: run.number, version: version.number, status: "final", practice: false, dataMode: term.dataMode },
          }),
        )
        .catch(() => undefined);
      await onStored(run.id, version.id);
    } catch (e) {
      setError(errorText(e));
      setStep("idle");
      onBusy?.(false);
    }
  }

  async function chooseSheet(file: File) {
    setError(null);
    setPending(null);
    setReading(true);
    try {
      const read = await readScheduleSheet(file);
      if ("sheet" in read) setSheet(read.sheet);
      else setPending(read.pending);
    } catch (e) {
      setError(`${file.name}: ${errorText(e)}`);
    } finally {
      setReading(false);
    }
  }

  function applyColumns() {
    if (!pending) return;
    try {
      const read = scheduleRowsFromTable(pending.headers, pending.rows, pending.map);
      const note = read.skipped ? `${plural(read.skipped, "row")} skipped (${SKIP_WHY})` : "every row used";
      setSheet({ name: pending.name, rows: read.rows, note });
      setPending(null);
    } catch (e) {
      setError(errorText(e));
    }
  }

  function clearSheet() {
    setSheet(null);
    setPending(null);
    setError(null);
  }

  const pickColumn = (role: keyof ScheduleMapping, value: string) =>
    setPending((p) => p && { ...p, map: { ...p.map, [role]: value === "" ? null : Number(value) } });

  const sheetSection = (
    <details className={s.sheet} id="store-schedule-sheet">
      <summary>{SHEET_SUMMARY}</summary>
      <div className="stack-sm">
        <p className="small muted">{SHEET_EXPLAINER}</p>
        <div className="cluster">
          <label className={cx("btn btn--sm btn--secondary", s.fileBtn)}>
            {reading ? "Reading…" : sheet || pending ? "Choose another sheet" : "Choose a sheet"}
            <input
              type="file"
              accept={SHEET_ACCEPT}
              disabled={busy}
              aria-label="Choose a schedule sheet (.xlsx, .xlsm or .csv)"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void chooseSheet(file);
                e.target.value = "";
              }}
            />
          </label>
          {(sheet || pending) && (
            <Button size="sm" variant="ghost" onClick={clearSheet} disabled={step !== "idle"}>
              {rows?.length ? "Use the Master sheet instead" : "Remove the sheet"}
            </Button>
          )}
        </div>
        {pending && (
          <div className={s.picks}>
            <p className="small">
              Which columns of <span className="mono">{pending.name}</span> hold the Andrew ID, the course and the section?{" "}
              {plural(pending.rows.length, "row")} below the header.
            </p>
            <div className={s.pickRow}>
              {(Object.keys(PICK_LABELS) as (keyof ScheduleMapping)[]).map((role) => (
                <Field key={role} label={PICK_LABELS[role]}>
                  <select value={pending.map[role] ?? ""} onChange={(e) => pickColumn(role, e.target.value)}>
                    <option value="">Choose a column…</option>
                    {pending.headers.map((h, i) => (
                      <option key={i} value={i}>
                        {h.trim() || `Column ${colLetter(i)}`}
                      </option>
                    ))}
                  </select>
                </Field>
              ))}
            </div>
            <div className="cluster">
              <Button size="sm" variant="primary" onClick={applyColumns} disabled={!picked(pending.map)}>
                Use these columns
              </Button>
              {!picked(pending.map) && <span className="small muted">Pick three different columns.</span>}
            </div>
          </div>
        )}
      </div>
    </details>
  );

  const body = (
    <div className="stack-sm">
      <p>{EXPLAINER}</p>
      {!active?.length ? (
        <p className="small muted" role="status">
          {sheet ? (
            <>
              No placements could be read from <span className="mono">{sheet.name}</span> ({sheet.note}). Check the file or choose
              another.
            </>
          ) : converted ? (
            "Convert again to read the section letters."
          ) : (
            "Drop the four school workbooks and press Convert only to read the section letters from the Master sheet's Students tab."
          )}
        </p>
      ) : (
        <>
          <p className="small muted">
            {sheet ? (
              <>
                {plural(active.length, "placement")} for {plural(students, "student")} read from <span className="mono">{sheet.name}</span>
                ; {sheet.note}.
              </>
            ) : (
              <>
                {plural(active.length, "section cell")} for {plural(students, "student")} read from{" "}
                <span className="mono">{sourceName ?? "the Master sheet"}</span>
                {unknownSectionsTail(unknownSections, tbaSections)}.
              </>
            )}
          </p>
          <ol className={s.steps}>
            <li>
              <strong>Check the stored schedule</strong>: the files are checked and saved, then every {sheet ? "row" : "cell"} is
              matched to a student and a section of its course.
            </li>
            <li>
              {/* round 9 (production label rule): no run number here */}
              <strong>Store as final</strong>: the schedule is stored as a new run, marked final, and its files are filed
              under Files.
            </li>
          </ol>
          <div className="cluster">
            <Button variant={review ? "secondary" : "primary"} onClick={() => void check()} disabled={busy}>
              {step === "checking" ? "Checking…" : review ? "Check again" : "Check the stored schedule"}
            </Button>
          </div>
          {review && (
            <Review
              checked={review}
              unknownSections={sheet ? [] : unknownSections}
              tbaSections={sheet ? [] : tbaSections}
              busy={busy}
              storing={step === "storing"}
              blocked={storeBlocked}
              onStore={() => void store()}
            />
          )}
        </>
      )}
      {sheetSection}
      {error && (
        <Notice
          tone="bad"
          actions={
            <Button size="sm" variant="ghost" onClick={() => setError(null)}>
              Dismiss
            </Button>
          }
        >
          {error}
        </Notice>
      )}
      {dialog}
    </div>
  );

  if (term.past) {
    return (
      <Panel title={TITLE} eyebrow={sheet ? "Past year · from a schedule sheet" : "Past year · from the Master sheet"} accent id="store-schedule">
        {body}
      </Panel>
    );
  }
  return (
    <details className={s.details} id="store-schedule">
      <summary>{SUMMARY}</summary>
      <Panel title={TITLE} eyebrow={sheet ? "From a schedule sheet" : "From the Master sheet's Students tab"}>
        {body}
      </Panel>
    </details>
  );
}

function Review({
  checked,
  unknownSections,
  tbaSections,
  busy,
  storing,
  blocked,
  onStore,
}: {
  checked: Checked;
  unknownSections: readonly string[];
  tbaSections: readonly string[];
  busy: boolean;
  storing: boolean;
  /** Why this viewer can't store it as final (an admin of the workspace does), or null. */
  blocked: string | null;
  onStore: () => void;
}) {
  const { re } = checked;
  const unknown = splitUnknownSections(unknownSections, tbaSections);
  const conflicts = re.warnings.filter((w) => / conflicts with /.test(w.message));
  const overMax = re.warnings.filter((w) => /over capacity/.test(w.message));
  const groups = groupRejected(re.rejected);
  const noSection = re.proposedUnplaced.length;
  // at most SHOWN rejected rows across the groups, largest group first
  const takes: number[] = [];
  let left = SHOWN;
  for (const g of groups) {
    const take = Math.min(g.rows.length, left);
    takes.push(take);
    left -= take;
  }
  const line = (w: { row: number | null; message: string }) => `${w.row ? `Row ${w.row}: ` : ""}${w.message}`;
  return (
    <div className={s.review} aria-live="polite">
      <LedgerFigures label="What the sheet holds">
        <LedgerFigure label="Placements read" value={re.accepted.length.toLocaleString()} sub={`${re.summary.students.toLocaleString()} students`} tone="ok" />
        <LedgerFigure label="Rows not matched" value={re.rejected.length.toLocaleString()} tone={re.rejected.length ? "warn" : "ok"} />
        <LedgerFigure label="Time conflicts kept" value={conflicts.length.toLocaleString()} tone={conflicts.length ? "warn" : "ok"} />
        <LedgerFigure label="Over the max" value={overMax.length.toLocaleString()} sub="section loads" tone={overMax.length ? "warn" : "ok"} />
        <LedgerFigure label="No section in the sheet" value={noSection.toLocaleString()} sub="required courses" tone={noSection ? "warn" : "ok"} />
      </LedgerFigures>
      {noSection > 0 && (
        <p className="small muted">
          {plural(noSection, "required course")} the sheet gives no section for: recorded as unplaced, not invented.
        </p>
      )}
      {groups.map((g, i) => {
        const take = takes[i] ?? 0;
        return (
          <details key={g.reason} className={s.group}>
            <summary>
              {g.label} · {plural(g.rows.length, "row")} dropped
            </summary>
            <ul className={s.list}>
              {g.rows.slice(0, take).map((r) => (
                <li key={`${r.row ?? "x"}-${r.andrewId ?? ""}-${r.course ?? ""}`} className="mono">
                  {r.row ? `Row ${r.row}: ` : ""}
                  {[r.andrewId, r.course, r.sectionKey].filter(Boolean).join(" · ")} — {r.reason}
                </li>
              ))}
              {g.rows.length > take && <li>…and {g.rows.length - take} more</li>}
            </ul>
          </details>
        );
      })}
      {conflicts.length > 0 && (
        <details className={s.group}>
          <summary>Time conflicts kept · {conflicts.length.toLocaleString()}</summary>
          <ul className={s.list}>
            {conflicts.slice(0, SHOWN).map((w, i) => (
              <li key={`${w.row ?? "x"}-${i}`} className="mono">
                {line(w)}
              </li>
            ))}
            {conflicts.length > SHOWN && <li>…and {conflicts.length - SHOWN} more</li>}
          </ul>
        </details>
      )}
      {overMax.length > 0 && (
        <details className={s.group}>
          <summary>Sections over the max · {overMax.length}</summary>
          <ul className={s.list}>
            {overMax.slice(0, SHOWN).map((w, i) => (
              <li key={`${w.row ?? "x"}-${i}`} className="mono">
                {line(w)}
              </li>
            ))}
            {overMax.length > SHOWN && <li>…and {overMax.length - SHOWN} more</li>}
          </ul>
        </details>
      )}
      {unknown.tba.length > 0 && (
        <details className={s.group}>
          <summary>Section keys listed as TBA (no meeting time) · {unknown.tba.length}</summary>
          <p className="small muted">The courses tab has these sections without a meeting time, so nobody can be placed in them; their rows are recorded as they were.</p>
          <ul className={s.keys}>
            {unknown.tba.slice(0, SHOWN).map((k) => (
              <li key={k}>
                <Chip tone="outline">{k}</Chip>
              </li>
            ))}
            {unknown.tba.length > SHOWN && <li className="small muted">…and {unknown.tba.length - SHOWN} more</li>}
          </ul>
        </details>
      )}
      {unknown.missing.length > 0 && (
        <details className={s.group}>
          <summary>Section keys not on the courses tab · {unknown.missing.length}</summary>
          <ul className={s.keys}>
            {unknown.missing.slice(0, SHOWN).map((k) => (
              <li key={k}>
                <Chip tone="outline">{k}</Chip>
              </li>
            ))}
            {unknown.missing.length > SHOWN && <li className="small muted">…and {unknown.missing.length - SHOWN} more</li>}
          </ul>
        </details>
      )}
      <div className={s.store}>
        <Button variant="dark" onClick={onStore} disabled={busy || !!blocked}>
          {storing ? "Storing…" : "Store as final"}
        </Button>
        <p className="small muted">
          {blocked ?? "Marked final at once: Students, the grid and Export read it; Build stays off for a final term."}
        </p>
      </div>
    </div>
  );
}
