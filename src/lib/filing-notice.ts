// Pure helpers of the filing notice (components/ArchiveFilingNotice.tsx), kept out of the component so node tests
// load them without React or next/link. Shared with the server: archive.ts imports the unfinished-filing words and
// gapLabel (the file names of the bulk dismissal's chain entry).
import { ALL_PROGRAMS, type RunOutput } from "./archive-naming";
import type { TermGapsDismissed } from "./types";

/** The words a "filing pending" record past its deadline is shown with (the notice, the Files page, the chain entry
 *  of its dismissal). */
export const FILING_UNFINISHED_REASON = "Not filed: the filing did not finish (the page was closed or reloaded while it was running). Use \"File this run's outputs now\".";

/** The gaps a page shows: one run's when `runId` is given (Results), else one term's when `termId` is (Build;
 *  2026-11-05, Set B QA: it showed every gap of the workspace, other terms' included, for ever), else all of them
 *  (Files). */
export function failuresToShow<T extends { runId: string; termId: string }>(all: readonly T[], scope: { runId?: string; termId?: string }): T[] {
  if (scope.runId) return all.filter((f) => f.runId === scope.runId);
  if (scope.termId) return all.filter((f) => f.termId === scope.termId);
  return [...all];
}

/** What the server says about a filing gap (archive_failures) as the notice needs it. */
export interface GapLike {
  id: string;
  kind: string;
  program: string;
  filename: string;
  source: string;
  termId: string;
  runId: string;
  reason: string;
  createdAt: string;
  unlogged?: boolean;
}
/** What the server says about an output still to be filed (archive_pending) as the notice needs it. */
export interface PendingLike {
  id: string;
  kind: string;
  program: string;
  termId: string;
  runId: string;
  final: boolean;
  createdAt: string;
  deadlineAt: string;
  overdue: boolean;
}

/** One line of the notice: a gap on record, or a pending output past its deadline shown as one (`pending: true`). */
export interface FilingGap {
  id: string;
  kind: string;
  program: string;
  filename: string;
  source: string;
  termId: string;
  runId: string;
  reason: string;
  createdAt: string;
  pending: boolean;
  unlogged: boolean;
}

/** 2026-11-05: what a page shows about a workspace's filings, in its scope: `gaps` (the failures on record plus every
 *  pending output past its deadline, newest first) and `inProgress` (the outputs still being filed, not yet overdue:
 *  the notice says so and polls until they are filed or become gaps). The server decides `overdue`
 *  (archive.ts FILING_DEADLINE_MS), so a browser clock that is off changes nothing. */
export function filingState<G extends GapLike, P extends PendingLike>(
  failures: readonly G[],
  pending: readonly P[],
  scope: { runId?: string; termId?: string },
): { gaps: FilingGap[]; inProgress: P[] } {
  const scopedPending = failuresToShow(pending, scope);
  const gaps: FilingGap[] = [
    ...failuresToShow(failures, scope).map((f) => ({
      id: f.id,
      kind: f.kind,
      program: f.program,
      filename: f.filename,
      source: f.source,
      termId: f.termId,
      runId: f.runId,
      reason: f.reason,
      createdAt: f.createdAt,
      pending: false,
      unlogged: f.unlogged === true,
    })),
    ...scopedPending
      .filter((p) => p.overdue)
      .map((p) => ({ id: p.id, kind: p.kind, program: p.program, filename: "", source: "run", termId: p.termId, runId: p.runId, reason: FILING_UNFINISHED_REASON, createdAt: p.createdAt, pending: true, unlogged: false })),
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { gaps, inProgress: scopedPending.filter((p) => !p.overdue) };
}

/** The short name of a gap: the filed name when there is one, else the file with its program when the program tells
 *  two apart ("cheat_sheet.xlsx · BIDA"; an advisor workbook already names its program). */
export function gapLabel(g: Pick<FilingGap, "kind" | "program" | "filename">): string {
  if (g.filename) return g.filename;
  const kind = g.kind || "file";
  const program = g.program && g.program !== ALL_PROGRAMS && !/^advisor_/.test(kind) ? ` · ${g.program}` : "";
  return `${kind}${program}`;
}

/** The runs whose missing outputs "File this run's outputs now" re-files, each with exactly the outputs missing (a
 *  run's own gaps and overdue pending records; never an upload's or a downloaded export's gap, which have no run to
 *  re-file from). Keyed `${termId}/${runId}`. */
export function refileTargets(gaps: readonly FilingGap[]): { termId: string; runId: string; only: RunOutput[] }[] {
  const byRun = new Map<string, { termId: string; runId: string; only: RunOutput[] }>();
  for (const g of gaps) {
    if (g.source !== "run" || !g.termId || !g.runId || !g.kind) continue;
    const key = `${g.termId}/${g.runId}`;
    const t = byRun.get(key) ?? { termId: g.termId, runId: g.runId, only: [] };
    if (!t.only.some((o) => o.kind === g.kind && o.program === g.program)) t.only.push({ kind: g.kind, program: g.program });
    byRun.set(key, t);
  }
  return [...byRun.values()];
}

/** 2026-11-14: the Files page's gaps grouped by term, in the order the newest gap of each term comes (the gaps are
 *  newest first already), so a term's gaps can be dismissed together ("Dismiss all for this term"). A gap of no term
 *  is its own group under "" . */
export function gapsByTerm<G extends Pick<FilingGap, "termId">>(gaps: readonly G[]): { termId: string; gaps: G[] }[] {
  const groups = new Map<string, G[]>();
  for (const g of gaps) groups.set(g.termId, [...(groups.get(g.termId) ?? []), g]);
  return [...groups].map(([termId, list]) => ({ termId, gaps: list }));
}

/** The note after "Dismiss all for this term": how many went, and whether more of that term are still on record. */
export function termDismissedWords(name: string, r: Pick<TermGapsDismissed, "gaps" | "pending" | "more">): string {
  const n = r.gaps + r.pending;
  return `Dismissed ${n} filing gap${n === 1 ? "" : "s"} for ${name}.${r.more ? " More of them are on record: dismiss again for the rest." : ""}`;
}

/** The in-progress line: how many outputs are still to be filed. */
export const inProgressWords = (n: number): string => `${n} file${n === 1 ? "" : "s"} still to file. This page follows the filing as each one lands.`;
