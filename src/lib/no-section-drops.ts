// Courses with no sections this term: tell Erin what to do, and build a drop-requirement batch.

import type { AssistantAction } from "./assistant-plan";
import type { Unplaced } from "./types";

export function noSectionGroups(unplaced: Unplaced[]): { course: string; students: string[]; reason: string }[] {
  const by = new Map<string, { students: string[]; reason: string }>();
  for (const [id, course, reason] of unplaced) {
    if (!/no sections/i.test(reason)) continue;
    const cur = by.get(course) ?? { students: [], reason };
    cur.students.push(id);
    by.set(course, cur);
  }
  return [...by.entries()].map(([course, v]) => ({ course, students: v.students, reason: v.reason }));
}

// round 9 wave 2 (QA U7): the Student Services Suite file, not "S3 export"
export function noSectionAdvice(course: string, count: number): string {
  return `Add ${course} sections to the course list (the Student Services Suite file) and re-upload, or drop the requirement for ${
    count === 1 ? "this student" : `these ${count} students`
  }.`;
}

export function dropRequirementActions(course: string, students: string[]): AssistantAction[] {
  return students.map((andrewId) => ({ kind: "drop" as const, andrewId, course }));
}

export function dropRequirementPreview(
  students: string[],
  roster: { andrewId: string; program: string; name?: string }[],
): { andrewId: string; program: string; name: string }[] {
  const of = new Map(roster.map((s) => [s.andrewId, s]));
  return students.map((andrewId) => ({
    andrewId,
    program: of.get(andrewId)?.program ?? "",
    name: of.get(andrewId)?.name?.trim() ?? "",
  }));
}
