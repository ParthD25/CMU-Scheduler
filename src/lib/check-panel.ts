// The state of the check after a build on Review results (CheckPanel.tsx), pure and client-safe so node:test runs it
// (2026-11-23). The panel only shows what the server sent for the version it read; it keeps no plan of its own.
//
// After an automatic correction (build-check.ts) the panel holds the saved version and nothing else: the plan and the
// suggestions made before it are never kept (the server sends their count, `notKept`). Check again then reads the
// saved version, also while the page is still on the version before it, and makes new suggestions for it. The page
// moves to a saved version a moment after the save (useAskApplied), and a check that read the older version would be
// refused as stale.
import type { BuildCheckResult, SchedulingReviewSnapshot } from "./types";

export type CheckPanelState =
  | { kind: "idle" }
  | { kind: "running" }
  | { kind: "ran"; result: Extract<BuildCheckResult, { ran: true }>; versionId: string }
  | { kind: "not_run"; result: Extract<BuildCheckResult, { ran: false }> }
  | { kind: "applied"; versionId: string; versionNumber: number; changes: number; rows: number; text?: string; notKept?: number;
      /** 2026-11-25: an automatic correction keeps the staff review of the version it corrected. One move between
       *  sections of a course leaves every unmet requirement as it was, so the notice still holds. */
      review?: SchedulingReviewSnapshot }
  | { kind: "error"; text: string };

/** A version of the run: its id and number. */
export interface VersionRef {
  id: string;
  number: number;
}

/** The version a check reads: the newer of the version on screen and the one the panel itself saved last (an automatic
 *  correction, an Apply or an Undo; null before any). The same number is the same version. */
export const checkedVersion = (saved: VersionRef | null, onScreen: VersionRef): string =>
  saved && saved.number > onScreen.number ? saved.id : onScreen.id;

/** The panel's state once a check that read `versionId` answers. An automatic correction is its saved version alone:
 *  nothing made before it is carried into it. */
export function afterCheck(result: BuildCheckResult, versionId: string): CheckPanelState {
  if (!result.ran) return { kind: "not_run", result };
  if (result.applied) {
    const a = result.applied;
    return { kind: "applied", versionId: a.versionId, versionNumber: a.versionNumber, changes: 1, rows: 1, text: a.text, notKept: a.notKept, ...(result.review ? { review: result.review } : {}) };
  }
  return { kind: "ran", result, versionId };
}
