// 2026-11-20 (the owner, either-or defaults and exemptions): Upload shows how each exemption was read - for each
// course a student is marked exempt FROM (whatever course the exemption tab names), how the build applies it. A
// single-course requirement is exempt = no course, unchanged. A member of a MULTI-COURSE either-or cell depends on the
// saved answer for THAT cell of the program (exempt-rule.ts, keyed by the program and the cell's exact course list):
// none of the courses (EXEMPT_WHOLE, "All of them"), one of the others (EXEMPT_FIRST_ONLY, "Just the named course"),
// or "not answered yet" (the build asks, and waives the whole requirement until then; a cell the Curriculum map changed
// reads as not answered again). Grouped by program and course. Review (2026-11-20): each student is read as the build
// reads them (final-check.ts groupState and exemptNamed under the saved answers), so a student whose placement
// names another course of the cell, or who is exempt from every course of it, is told what really happens, and a
// first-only student is moved only to the courses they are not exempt from. Pure (no React, no Firebase): safe for
// node --test, the browser and the server.
import { EXEMPT_FIRST_ONLY, exemptCourses, exemptNamed, exemptRuleKey, groupState, groupsFor } from "./final-check";
import { exemptMoveWords, isExemptRule } from "./exempt-rule";
import type { Dataset } from "./types";

export type ExemptReadDataset = Pick<Dataset, "programs" | "students" | "exemptions"> &
  Partial<Pick<Dataset, "placements" | "placementGroups">>;

export interface ExemptReadRow {
  program: string;
  /** the course the exemption names (cell order is not assumed: whatever the tab gave) */
  course: string;
  count: number;
  /** "single": a single-course requirement (exempt = no course). "multi": a member of a multi-course either-or cell. */
  kind: "single" | "multi";
  /** the either-or cell's courses, in cell order (multi only) */
  cell?: string[];
  /** the cell's saved-answer key (exempt-rule.ts exemptRuleKey; multi only) */
  key?: string;
  /** the saved answer for this cell (multi only; undefined = not answered yet, or the map changed the cell) */
  rule?: string;
  /** the courses of the cell a first-only exemption moves the student to: the ones they are not exempt from (multi
   *  only; final-check.ts fillOptions) */
  others?: string[];
  /** multi only (review, 2026-11-20): "rule" = the saved answer for the cell decides (exemptNamed); "takes" = the
   *  student's placement or pick names another course of the cell (`takes`), whatever the answer; "none" = exempt from
   *  every course of the cell, or marked exempt for the whole requirement: no course, whatever the answer */
  outcome?: "rule" | "takes" | "none";
  /** the course a "takes" row's placement or pick names */
  takes?: string;
}

/** How every exemption in the checked dataset was read and will be applied, grouped by program and course. `rules` is
 *  the term's saved answers by cell key (exempt-rule.ts); a cell with none reads as not answered yet. Sorted by program
 *  then course. */
export function exemptReadingRows(ds: ExemptReadDataset, rules: Record<string, string> = {}): ExemptReadRow[] {
  const tally = new Map<string, ExemptReadRow>();
  // the build's view: the saved answers written on, so groupState reads "remaining" under first-only
  const view = { ...ds, exemptRules: rules };
  for (const st of ds.students) {
    const exempt = exemptCourses(ds, st.andrewId);
    for (const course of exempt) {
      // review (2026-11-21): every multi-course cell of the program that lists the course (the build applies each
      // cell's own answer), not only the first; none: a single-course requirement
      const groups = groupsFor(ds, st.program).filter((g) => g.courses.length >= 2 && g.courses.includes(course));
      for (const group of groups.length ? groups : [null]) {
        let row: ExemptReadRow;
        if (!group) {
          row = { program: st.program, course, count: 0, kind: "single" };
        } else {
          const cellKey = exemptRuleKey(st.program, group.courses);
          const rule = rules[cellKey];
          const [state, pick] = groupState(view, st.andrewId, group);
          const outcome = exemptNamed(view, st.andrewId, group).includes(course)
            ? "rule"
            : state === "pick" || state === "replaced"
              ? "takes"
              : "none";
          row = {
            program: st.program,
            course,
            count: 0,
            kind: "multi",
            cell: [...group.courses],
            key: cellKey,
            ...(isExemptRule(rule) ? { rule } : {}),
            // the courses they are not exempt from: where first-only moves them (fillOptions under "remaining")
            others: outcome === "rule" ? group.courses.filter((c) => !exempt.has(c)) : [],
            outcome,
            ...(outcome === "takes" ? { takes: pick } : {}),
          };
        }
        // one row per program, cell, course and outcome (two students exempt from 90-707 who move to different courses,
        // or one of whom is placed elsewhere, are told apart; review, 2026-11-21: by the courses they move to only when
        // the line names them, under "Just the named course")
        const key = exemptReadRowKey(row);
        const had = tally.get(key);
        if (had) had.count++;
        else tally.set(key, { ...row, count: 1 });
      }
    }
  }
  return [...tally.values()].sort(
    (a, b) =>
      `${a.program} ${a.course}`.localeCompare(`${b.program} ${b.course}`) ||
      OUTCOME_ORDER.indexOf(a.outcome ?? "rule") - OUTCOME_ORDER.indexOf(b.outcome ?? "rule") ||
      (a.key ?? "").localeCompare(b.key ?? ""),
  );
}

const OUTCOME_ORDER = ["rule", "takes", "none"];

/** The key one row is tallied (and listed) under: the program, the cell, the course and the outcome, plus where the
 *  students move to when the line names it (a "Just the named course" answer). Review (2026-11-21): the courses they
 *  move to split rows only then, so an unanswered or "All of them" line is never printed twice. */
export function exemptReadRowKey(r: ExemptReadRow): string {
  const moved = r.outcome === "rule" && r.rule === EXEMPT_FIRST_ONLY ? (r.others ?? []).join(";") : "";
  return [r.program, r.key ?? "", r.course, r.outcome ?? "", r.takes ?? "", moved].join("\u0000");
}

/** The exemptions read: each (student, course) once, however many cells list the course (review, 2026-11-21). */
export function exemptReadCount(ds: ExemptReadDataset): number {
  return ds.students.reduce((n, st) => n + exemptCourses(ds, st.andrewId).size, 0);
}

/** "90-707; 90-711; 90-777" for a cell. */
const cellOf = (courses: readonly string[]): string => courses.join("; ");

/** The students covered by the rows (the total count across groups). */
export const exemptReadTotal = (rows: readonly ExemptReadRow[]): number => rows.reduce((n, r) => n + r.count, 0);

export function exemptReadHeadline(rows: readonly ExemptReadRow[], total = exemptReadTotal(rows)): string {
  if (!total) return "No exemptions were read from the files.";
  return `${total} exemption${total === 1 ? "" : "s"} read. How each is applied:`;
}

/** One row in plain words: what the exemption names and what the build does with it. `usePreferences`: the term's
 *  "Use students' preferred courses" setting (a preference is promised only while it is on). */
export function exemptReadLine(r: ExemptReadRow, usePreferences = false): string {
  const who = `${r.count} student${r.count === 1 ? "" : "s"} exempt from ${r.course}`;
  if (r.kind === "single") return `${who}: no course (a single-course requirement).`;
  const cell = r.cell ? ` in the requirement (${cellOf(r.cell)})` : "";
  if (r.outcome === "takes") return `${who}${cell}: takes ${r.takes}, the course their placement names.`;
  if (r.outcome === "none") return `${who}${cell}: exempt from every course of it. No course from this requirement.`;
  if (r.rule === EXEMPT_FIRST_ONLY) {
    return `${who}${cell}: just the named course. ${exemptMoveWords(r.others ?? [], usePreferences)}`;
  }
  if (isExemptRule(r.rule)) return `${who}${cell}: all of them. No course from this requirement.`;
  return `${who}${cell}: not answered yet. The build asks whether they are exempt from all of them or just the named course; until then no course from this requirement.`;
}
