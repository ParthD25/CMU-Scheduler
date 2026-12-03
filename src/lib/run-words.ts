// Plain words for a schedule on the Dashboard, Results and Build pages (round 9 wave 2). Run and version numbers stay
// behind each page's Details toggle (RunDetails); these lines carry no numbers a reader has to decode. Pure, so
// node --test loads it.
import type { Run, Term } from "./types";

const n = (x: number) => x.toLocaleString("en-US");

/** QA D13: "1,713 of 1,756 course requests placed", never a bare "of 1,756". `total` is placed + unplaced. */
export function requestsPlacedLine(placed: number, total: number): string {
  return `${n(placed)} of ${n(total)} course request${total === 1 ? "" : "s"} placed`;
}

/** QA U1: a previous year's schedule in one word, "Final" or "Draft", never "Scheduler · Run #1". A term with a final
 *  run (or whose head run is final, as a stored Master sheet is) is Final; anything else is still a Draft. */
export function scheduleWord(term: Pick<Term, "finalRunId">, headRun: Pick<Run, "status"> | null | undefined): "Final" | "Draft" {
  return term.finalRunId || headRun?.status === "final" ? "Final" : "Draft";
}

/** QA D5: a program with no students in the run, or none placed by it, is "Not in this run", not "In review". */
export function notInRunProgram(students: number | null, placed: boolean | null): boolean {
  return students === 0 || placed === false;
}

/** The run on screen in one word, for a page's Details toggle: Practice, Final, Test run, Older run (not the term's
 *  head run) or Draft. `latest` false (an older version of a final run) is not the final schedule: Draft, as its files
 *  say. Round 9 (review): one rule for Results and the Class calendar, which called a test or older run "Draft". */
export function runStateWord(
  run: Pick<Run, "id" | "status" | "practice">,
  headRunId: string | null | undefined,
  latest = true,
): "Practice" | "Final" | "Test run" | "Older run" | "Draft" {
  if (run.practice) return "Practice";
  if (run.status === "final") return latest ? "Final" : "Draft";
  if (run.status === "test") return "Test run";
  return run.id !== headRunId ? "Older run" : "Draft";
}

/** Round 9 (review): the word a page header stamps, only when the run on screen isn't the term's working draft (a
 *  final, a test run or an older run), so nobody reads or edits one by mistake; null for the working draft, whose
 *  "Draft" is said once, on Export. No run number: that sits behind Details. Review, Results and the Class calendar. */
export function runStampWord(run: Pick<Run, "id" | "status">, headRunId: string | null | undefined): "Final" | "Test run" | "Older run" | null {
  return run.status === "final" ? "Final" : run.status === "test" ? "Test run" : run.id !== headRunId ? "Older run" : null;
}

/** Round 9 (review): the word on a printed Class calendar, as the cheat sheet's file stamps it: FINAL only for a final
 *  run's latest version, DRAFT for everything else. Paper leaves the app, so it keeps the word the screen drops. */
export function paperRunWord(run: Pick<Run, "status">, latest: boolean): "FINAL" | "DRAFT" {
  return run.status === "final" && latest ? "FINAL" : "DRAFT";
}

/** Round 9 (review): how a run relates to its run.source, for Results ("was 15 in the run it was built on"). Only a
 *  restore is a copy; every build after the first starts from the previous head run, so it is built on that run. */
export function sourceVerb(run: Pick<Run, "kind">): "copied from" | "built on" {
  return run.kind === "restore" ? "copied from" : "built on";
}
