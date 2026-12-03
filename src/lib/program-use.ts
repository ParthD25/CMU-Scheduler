// Pure (no Firebase; node:test, browser and server). Which classes the programs use (the owner, 2026-11-20: Erin does
// not need notes about classes no program uses). Python twin: scheduler/program_use.py; the shared cases are in
// tests/fixtures/program_use_vectors.json.
//
// A course is a class the programs use when any of these holds:
//   * it is on any program's curriculum (coreCourses);
//   * it is a member of any either-or set (placementGroups);
//   * a placement or exemption cell places a student into it (a `placements` value that is not EXEMPT);
//   * a row of the term holds it: a student placed in it or left out of it, or a Master sheet placement.
// A course only marked EXEMPT does not count. With no programs at all the answer is null: every class counts and
// nothing is folded or hidden. The rule only decides what the browser folds or hides by default; stored counts,
// downloads, builds and checks never read it.

import type { Dataset } from "./types";

const EXEMPT = "EXEMPT";

export type ProgramUseDataset = Pick<Dataset, "programs"> & Partial<Pick<Dataset, "placements" | "placementGroups">>;

/** The courses the programs use, or null (no programs: every class counts). `rows` are any rows whose second item is a
 *  course: assignments, unplaced rows or Master seed rows. */
export function programCourses(
  ds: ProgramUseDataset | null | undefined,
  rows: Iterable<readonly unknown[]> = [],
): Set<string> | null {
  const programs = ds?.programs ?? [];
  if (!programs.length) return null;
  const out = new Set<string>();
  for (const p of programs) for (const c of p.coreCourses ?? []) if (c) out.add(String(c));
  for (const g of ds?.placementGroups ?? []) for (const c of g.courses ?? []) if (c) out.add(String(c));
  for (const cells of Object.values(ds?.placements ?? {})) {
    for (const value of Object.values(cells ?? {})) {
      const v = String(value ?? "").trim();
      if (v && v.toUpperCase() !== EXEMPT) out.add(v);
    }
  }
  for (const row of rows) {
    const course = row[1];
    if (typeof course === "string" && course) out.add(course);
  }
  return out;
}

/** The course of a section key ("95-703 A" -> "95-703"). */
export const courseOf = (key: string): string => (key ? key.trim().split(" ", 1)[0] : "");

/** True when the section's course is a class the programs use, and always when `use` is null. */
export const isProgramSection = (use: ReadonlySet<string> | null, key: string): boolean => use === null || use.has(courseOf(key));

/** True when the course is a class the programs use, and always when `use` is null. */
export const isProgramCourse = (use: ReadonlySet<string> | null, course: string): boolean => use === null || use.has(course);
