import { isCourseNumber } from "./choices";
import { adminDb, termOf } from "./firebaseAdmin";
import { groupsFor } from "./final-check";
import { isZSection } from "./section-kind";
import { getDataset, getRun } from "./store";
import type { Assignment, Dataset, Run, SchedulingReviewSnapshot, Term, Unplaced } from "./types";

type Courses = NonNullable<SchedulingReviewSnapshot["sectionChanges"]>["courses"];

function requiredCourses(ds: Dataset, scope: readonly string[]): Map<string, Set<string>> {
  const roster = new Set(ds.students.map(({ program }) => program));
  return new Map(ds.programs.filter(({ name }) => roster.has(name) && (!scope.length || scope.includes(name)))
    .map(({ name, coreCourses }) => [name, new Set([...coreCourses, ...groupsFor(ds, name).flatMap(({ courses }) => courses)])]));
}

function comparableSections(ds: Dataset): Map<string, Set<string>> {
  const sections = new Map<string, Set<string>>();
  for (const section of ds.sections) {
    if (isZSection(section)) continue;
    const keys = sections.get(section.course) ?? new Set<string>();
    keys.add(`${section.course} ${section.section.trim().toUpperCase()}`);
    sections.set(section.course, keys);
  }
  return sections;
}

/** Only flag a drop in offerings for a continuing requirement with a current schedule row or request. */
export function compareSectionOfferings(
  current: Dataset, currentScope: readonly string[], prior: Dataset, priorScope: readonly string[],
  rows: Iterable<Assignment | Unplaced>,
): Courses {
  const currentRequirements = requiredCourses(current, currentScope);
  const priorRequirements = requiredCourses(prior, priorScope);
  const programsByStudent = new Map(current.students.map(({ andrewId, program }) => [andrewId, program]));
  const affected = new Map<string, Set<string>>();
  for (const [student, course] of rows) {
    const program = programsByStudent.get(student);
    if (!program || !isCourseNumber(course) || !currentRequirements.get(program)?.has(course) || !priorRequirements.get(program)?.has(course)) continue;
    const programs = affected.get(course) ?? new Set<string>();
    programs.add(program);
    affected.set(course, programs);
  }
  const currentSections = comparableSections(current);
  const priorSections = comparableSections(prior);
  return [...affected.keys()].sort().flatMap((course) => {
    const before = priorSections.get(course);
    const now = currentSections.get(course) ?? new Set<string>();
    if (!before || before.size <= now.size) return [];
    return [{ course, programs: [...affected.get(course)!].sort(),
      missingSections: [...before].filter((key) => !now.has(key)).sort(), currentSections: [...now].sort() }];
  });
}

/** A comparison needs one saved final schedule from the same season, one year earlier, in the same workspace. */
export async function previousYearSectionChanges(
  term: Term, run: Run, assignments: readonly Assignment[], unplaced: readonly Unplaced[],
): Promise<SchedulingReviewSnapshot["sectionChanges"]> {
  if (run.practice || (!assignments.length && !unplaced.length)) return undefined;
  const snapshots = await adminDb().collection("terms").where("workspaceId", "==", term.workspaceId)
    .where("year", "==", term.year - 1).where("season", "==", term.season).get();
  const candidates = snapshots.docs.map(termOf).filter((prior) =>
    (prior.status === "archived" || prior.status === "final") && prior.finalRunId && prior.dataMode === term.dataMode,
  );
  if (candidates.length !== 1) return undefined;
  const prior = candidates[0];
  const priorRun = await getRun(prior.id, prior.finalRunId!);
  if (priorRun.practice || priorRun.status !== "final") return undefined;
  const [current, savedPrior] = await Promise.all([getDataset(term.id, run.datasetId), getDataset(prior.id, priorRun.datasetId)]);
  function* demand() {
    yield* assignments;
    yield* unplaced;
  }
  const courses = compareSectionOfferings(current.dataset, run.programs, savedPrior.dataset, priorRun.programs, demand());
  return courses.length ? { priorTermName: prior.name, courses } : undefined;
}
