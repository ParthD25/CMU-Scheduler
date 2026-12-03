// One threshold for "Max section spread" (round 8.1, B4): the largest gap between a course's sections, each measured
// from its target by section max (since 2026-11-10; the engine's balance.course_gap). Results, the dashboard and
// History all colour it with this.

/** A spread of this many seats or fewer is fine; more is shown as a warning. */
export const SPREAD_OK = 2;

/** PR 3 (2026-11-10): which measure a saved run's "Max section spread" is (balance.SPREAD_MEASURE). 3 (2026-11-20):
 *  the course's gap from target, targets by typed max, read over the sections a build may fill (never a Z section, and
 *  no class with no set time when the term said no). 2: the same gap over every section. A run saved before PR 3
 *  carries none and measured something else (1: one section's largest distance from a target by seats). Runs of two
 *  measures are never compared as if they were one figure. */
export const SPREAD_MEASURE = 3;
export const spreadMeasureOf = (s: { spreadMeasure?: number } | null | undefined): number => s?.spreadMeasure ?? 1;
/** Two runs' spreads can be compared (History's compare): the same measure. */
export const sameSpreadMeasure = (a: { spreadMeasure?: number } | null | undefined, b: { spreadMeasure?: number } | null | undefined): boolean =>
  spreadMeasureOf(a) === spreadMeasureOf(b);

/** 2026-11-19 (review of #140): a saved summary whose spread is of an older measure (any measure but SPREAD_MEASURE;
 *  since 2026-11-20 that includes 2). The terms, runs and versions tables and the Dashboard's Previous years mark it
 *  with OLD_MEASURE and never colour it: the threshold above is of the measure now, and a column of both read as one
 *  figure. No summary (a term with no run) is not one. */
export const oldSpreadMeasure = (s: { spreadMeasure?: number } | null | undefined): boolean =>
  !!s && spreadMeasureOf(s) !== SPREAD_MEASURE;
/** The faint marker beside such a figure, and its title. */
export const OLD_MEASURE = "old measure";
export const OLD_MEASURE_TITLE = "Measured another way before; not comparable with newer runs";
