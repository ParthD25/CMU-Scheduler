// Which programs a run covers (round 8.1 review, F6). Export writes an advisor workbook only for a program with at least
// one placed student in the run the program files come from, so the Dashboard's "Not in this run" reads the same rows
// (term.programsInScope does not say: Build ignores it and every upload resets it to []).
import type { Assignment, Student } from "./types";

/** Programs with at least one placed student in these assignments (each student's program from the run's dataset). */
export function programsWithPlacements(
  students: readonly Pick<Student, "andrewId" | "program">[],
  assignments: readonly Assignment[],
): Set<string> {
  const placed = new Set(assignments.map(([andrewId]) => andrewId));
  return new Set(students.filter((st) => placed.has(st.andrewId)).map((st) => st.program));
}
