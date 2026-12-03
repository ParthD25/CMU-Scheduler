// Units against the core unit target (round 9): ONE formula, units + freed - target, where `units` are the units the
// schedule places, `freed` the units of the courses the student is exempt from (an exemption counts toward the target;
// review, 2026-11-21: only one that waives its course, freedCourses),
// and `target` the program's core unit target. A target of 0 or none is "no target on file": no figure at all. Python
// twin: scheduler/metrics.py units_vs_target (units.test.mjs runs both). Targets set in the app (Term.unitTargets, per
// program) win over the programs file's at every build (withUnitTargets, from build-choices). Pure: safe for node:test.
import { groupState, groupsFor } from "./final-check";
import type { Assignment, Dataset } from "./types";

/** units + freed - target; null when there is no target (0 or missing). Negative = below the target by that much. */
export function unitsVsTarget(units: number, freed: number, target: number | null | undefined): number | null {
  return target && target > 0 ? units + freed - target : null;
}

export const isBelowTarget = (vsTarget: number | null | undefined): boolean => typeof vsTarget === "number" && vsTarget < 0;

export interface StudentUnits {
  andrewId: string;
  program: string;
  /** units the schedule places */
  units: number;
  /** units of the courses the student is exempt from */
  freed: number;
  /** the program's core unit target; null = none on file */
  target: number | null;
  /** units + freed - target; null without a target */
  vsTarget: number | null;
}

/** A course's units for an exemption: its first section by letter (the engine's ds.sections_for(c)[0]); 0 when the
 *  course has no section this term. */
function courseUnits(ds: Dataset): (course: string) => number {
  const first = new Map<string, { section: string; units: number }>();
  for (const s of ds.sections) {
    const cur = first.get(s.course);
    if (!cur || s.section < cur.section) first.set(s.course, { section: s.section, units: s.units || 0 });
  }
  return (course) => first.get(course)?.units ?? 0;
}

/** models.Dataset.freed_courses (review, 2026-11-21): the courses whose units the student's exemptions free: every
 *  course listed as exempt, except one whose every cell the student still takes a course of (moved off it under "Just
 *  the named course", group state "remaining", or a member pick deciding the cell, "pick"). There the other course
 *  meets the requirement, so counting the exempt one too would count it twice. A course that also sits in a cell the
 *  exemption waives (two cells of one program sharing it, one answered "All of them") still frees its units: that cell
 *  has no course to count. */
export function freedCourses(
  ds: Pick<Dataset, "programs" | "exemptions" | "students"> & Partial<Pick<Dataset, "placements" | "placementGroups" | "exemptRules">>,
  andrewId: string,
  program: string,
): string[] {
  const exempt = ds.exemptions[andrewId] ?? [];
  if (!exempt.length) return exempt;
  const states = new Map<string, string[]>(); // course -> the state of each of the program's cells that holds it
  for (const g of groupsFor(ds, program)) {
    const state = groupState(ds, andrewId, g)[0];
    for (const c of g.courses) states.set(c, [...(states.get(c) ?? []), state]);
  }
  const taken = new Set([...states].filter(([, cells]) => cells.every((s) => s === "remaining" || s === "pick")).map(([c]) => c));
  return exempt.filter((c) => !taken.has(c));
}

/** One exemption an older convert expanded (models.Dataset.legacy_group_exemptions, 2026-11-05): the student, the
 *  choice group its EXEMPT was stored under, and every alternative of that group, all of which the stored dataset
 *  lists as exempt. */
export interface LegacyGroupExemption {
  andrewId: string;
  groupId: string;
  courses: string[];
}

/**
 * Datasets converted before 2026-11-05 stored one Master EXEMPT as the choice group's id ("ppm_stats": "EXEMPT") and
 * listed EVERY alternative of the group as exempt, so the freed units counted each alternative (three stats courses
 * for one exemption). A convert since keeps the one course (COURSE_MARK). Such a stored dataset still reads: the
 * waiver is honoured, but its freed units are over-counted, and nobody can tell from the data which alternative the
 * Master named. This finds those rows so the pages can say so (Python twin: models.Dataset.legacy_group_exemptions);
 * the fix is to convert the term's files again. Empty for every dataset converted since, and for any without groups.
 */
export function legacyGroupExemptions(ds: Pick<Dataset, "exemptions"> & Partial<Pick<Dataset, "placements" | "placementGroups">>): LegacyGroupExemption[] {
  const groups = new Map((ds.placementGroups ?? []).filter((g) => g.courses.length >= 2).map((g) => [g.id, g]));
  const out: LegacyGroupExemption[] = [];
  for (const [andrewId, mine] of Object.entries(ds.placements ?? {})) {
    const exempt = new Set(ds.exemptions[andrewId] ?? []);
    for (const [key, value] of Object.entries(mine ?? {})) {
      if (key.startsWith("course_") || typeof value !== "string" || value.trim().toUpperCase() !== "EXEMPT") continue;
      const g = groups.get(key);
      if (g && g.courses.every((c) => exempt.has(c))) out.push({ andrewId, groupId: g.id, courses: [...g.courses] });
    }
  }
  return out.sort((a, b) => a.andrewId.localeCompare(b.andrewId) || a.groupId.localeCompare(b.groupId));
}

/** The warning line for those rows ("" when there are none): what is over-counted and what to do about it. */
export function legacyExemptionsLine(rows: readonly LegacyGroupExemption[]): string {
  if (!rows.length) return "";
  const students = new Set(rows.map((r) => r.andrewId)).size;
  const eg = rows[0];
  return `${students} student${students === 1 ? "" : "s"} carry an exemption an older convert expanded to every alternative of a choice group (e.g. ${eg.andrewId}: ${eg.courses.join(", ")} for one EXEMPT), so their freed units count each alternative. Convert the term's files again for exact figures.`;
}

/** Every student's units against the target, in the dataset's order. */
export function studentUnits(ds: Dataset, assignments: readonly Assignment[]): StudentUnits[] {
  const units = new Map(ds.sections.map((s) => [`${s.course} ${s.section}`, s.units || 0]));
  const placed = new Map<string, number>();
  for (const [aid, , key] of assignments) placed.set(aid, (placed.get(aid) ?? 0) + (units.get(key) ?? 0));
  const unitsOf = courseUnits(ds);
  const target = new Map(ds.programs.map((p) => [p.name, p.coreUnitTarget || null]));
  return ds.students.map((st) => {
    const freed = freedCourses(ds, st.andrewId, st.program).reduce((n, c) => n + unitsOf(c), 0);
    const t = target.get(st.program) ?? null;
    const scheduled = placed.get(st.andrewId) ?? 0;
    return { andrewId: st.andrewId, program: st.program, units: scheduled, freed, target: t, vsTarget: unitsVsTarget(scheduled, freed, t) };
  });
}

/** How many students are below their target (optionally only these programs'). */
export function belowTargetCount(ds: Dataset, assignments: readonly Assignment[], programs?: readonly string[]): number {
  const only = programs?.length ? new Set(programs) : null;
  return studentUnits(ds, assignments).filter((r) => (!only || only.has(r.program)) && isBelowTarget(r.vsTarget)).length;
}

/** Whether any program has a unit target (no target anywhere: no units figure is shown). */
export const hasUnitTargets = (ds: Pick<Dataset, "programs">): boolean => ds.programs.some((p) => (p.coreUnitTarget ?? 0) > 0);

/** A unit target set in the app: a whole number from 1 to this (the server's check, store.ts patchTerm). */
export const UNIT_TARGET_MAX = 400;
const validTarget = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= UNIT_TARGET_MAX;

/** The run's programs (`programs`; all when empty) whose unit target set for the term now differs from the one the
 *  run was built with (round 9 review). A run's figures, its files and its Final check all use the targets it was
 *  built with (build-choices.ts applies the term's at each build); these say to build again. A target cleared since
 *  the build can't be told from the programs file's here, so it is not listed. */
export function changedUnitTargets(
  runDs: Pick<Dataset, "programs">,
  targets: Readonly<Record<string, number>> | null | undefined,
  programs?: readonly string[],
): string[] {
  if (!targets) return [];
  const only = programs?.length ? new Set(programs) : null;
  return runDs.programs
    .filter((p) => (!only || only.has(p.name)) && validTarget(targets[p.name]) && targets[p.name] !== p.coreUnitTarget)
    .map((p) => p.name)
    .sort();
}

/** The line under a "Below unit target" figure when targets changed since the run was built. */
export const changedTargetsLine = (names: readonly string[]): string =>
  `Unit targets changed since this run was built (${names.join(", ")}): build again to count them`;

/** The dataset with the term's unit targets applied (a value from 1 to 400 wins over the programs file's; anything
 *  else is ignored): the SAME object when nothing changes, so a build with nothing to apply keeps its dataset id. */
export function withUnitTargets(ds: Dataset, targets: Readonly<Record<string, number>> | null | undefined): Dataset {
  if (!targets) return ds;
  let changed = false;
  const programs = ds.programs.map((p) => {
    const t = targets[p.name];
    if (!validTarget(t) || t === p.coreUnitTarget) return p;
    changed = true;
    return { ...p, coreUnitTarget: t };
  });
  return changed ? { ...ds, programs } : ds;
}
