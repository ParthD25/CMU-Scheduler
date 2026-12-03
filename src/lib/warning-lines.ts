// Pure (no Firebase; node:test and browser). The Results page's Warnings panel lines (results/page.tsx warningLines
// collects them as it always has: the run's warnings, its notes and room lines, the over-the-max figure's lines, the
// upload's import warnings and the practice line).
//
// 2026-11-20 (the owner: Erin does not need notes about classes no program uses): each line says whether it came from
// the upload's import report, and an upload line keeps its `about`. Only an upload line can fold (warning-fold.ts);
// the run's notes, the over-the-max lines, the room lines and the practice line always show. A report stored before
// 2026-11-20 has no `about`, so nothing of it folds.

import type { Issue, IssueAbout } from "./types";
import { foldNotes } from "./warning-fold";

export interface WarningLine {
  text: string;
  /** What the line is about (an upload line the converter marked); missing on every other line. */
  about?: IssueAbout;
  /** True for a line of the upload's import report: the only lines that may fold. */
  fromUpload: boolean;
}

/** A line of the run or the page itself: never folds. */
export const runLine = (text: string): WarningLine => ({ text, fromUpload: false });

/** The upload's import warnings as lines, each with its `about` when the converter marked it. */
export const uploadLines = (warnings: readonly Issue[]): WarningLine[] =>
  warnings.map((w) => ({ text: w.message, fromUpload: true, ...(w.about ? { about: w.about } : {}) }));

/** The panel's lines split into those shown and the upload lines folded (a line not from the upload never folds,
 *  whatever it carries). */
export function foldWarningLines(lines: readonly WarningLine[], use: ReadonlySet<string> | null): { shown: WarningLine[]; folded: WarningLine[] } {
  return foldNotes(
    lines.map((l) => (l.fromUpload || !l.about ? l : { ...l, about: undefined })),
    use,
  );
}
