// Pure helpers for one-click Build schedule (no API imports — safe for node:test).
import type { Dataset } from "@/lib/types";

/** Programs with at least one student and at least one core course (skip empty). Schedules every uploaded program. */
export function programsReadyToRun(dataset: Dataset, programsInScope: string[] = []): string[] {
  void programsInScope;
  const byProgram = new Map<string, number>();
  for (const st of dataset.students) byProgram.set(st.program, (byProgram.get(st.program) ?? 0) + 1);
  return [...dataset.programs]
    .filter((p) => (byProgram.get(p.name) ?? 0) > 0 && p.coreCourses.length > 0)
    .map((p) => p.name)
    .sort((a, b) => a.localeCompare(b));
}

/** Engine convention: [] means every program in the dataset. */
export function engineProgramsArg(datasetProgramNames: string[], selected: string[]): string[] {
  const all = [...datasetProgramNames].sort((a, b) => a.localeCompare(b));
  const picked = [...selected].sort((a, b) => a.localeCompare(b));
  return all.length > 0 && all.every((p, i) => p === picked[i]) ? [] : selected;
}

/** Plain skip lines for programs present in the dataset but not ready to schedule. */
export function programSkipNotes(dataset: Dataset): string[] {
  const byProgram = new Map<string, number>();
  for (const st of dataset.students) byProgram.set(st.program, (byProgram.get(st.program) ?? 0) + 1);
  const notes: string[] = [];
  const seen = new Set<string>();
  for (const p of dataset.programs) {
    seen.add(p.name);
    const n = byProgram.get(p.name) ?? 0;
    if (n === 0) notes.push(`${p.name}: 0 students in this file`);
    else if (!p.coreCourses.length) notes.push(`${p.name}: no core courses found`);
  }
  for (const [name, n] of [...byProgram.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (seen.has(name)) continue;
    notes.push(n === 0 ? `${name}: 0 students in this file` : `${name}: no core courses found`);
  }
  return notes;
}
