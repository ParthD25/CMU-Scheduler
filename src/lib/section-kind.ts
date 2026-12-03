// 2026-11-20. Which sections a build may put a new student in, and the gate that checks a build kept to it. Two arms:
// (1) Z sections (the build plan's section 7): a section whose letter starts with Z is never filled by the build. A
// person can still place a student there by hand; the move preview says it is a Z section. Only the letter decides
// (a remote section with another letter is an ordinary section). (2) The TBA question (the owner, 2026-11-19 late):
// before a build the app asks once per term, place students in classes with no set time (TBA)? With "no" the build
// places nobody new in a section with no meeting time. Kept rows stay in either kind (the office's placements, a
// person's locked rows, the rows of students outside the build). Pure (no React, no Firebase): browser, server and
// node:test. Twin of scheduler/models.py is_z_letter / build_may_fill / Z_ONLY, engine.TBA_LEFT_OUT and
// webapi.rows_the_build_may_not_add; section-kind.test.mjs runs both sides on the same cases.
import { fillOptions, groupState, groupsFor, requirementsOf } from "./final-check";
import type { Assignment, Dataset, Section } from "./types";

/** models.Section.time_tba: no meeting time yet (TBA on the sheets, or the Master's DNM rows). */
export const isTbaSection = (s: Pick<Section, "meetings">): boolean => !(s.meetings ?? []).length;

/** models.is_z_letter / Section.z_section: the section letter, trimmed and upper-cased, starts with Z. Twin of the
 *  engine's rule; a parity test runs both. */
export const isZSection = (s: Pick<Section, "section">): boolean => s.section.trim().toUpperCase().startsWith("Z");

/** models.build_may_fill: the one rule for which sections a build may put a new student in. Never a Z section; and a
 *  section with no set time only when `placeTba`, the term's answer, is true (the default when the argument is
 *  omitted; the build passes the term's answer, and an unanswered build excludes: store.ts createRun and the Python
 *  op_schedule read a missing answer as false). */
export const buildMayFill = (s: Pick<Section, "meetings" | "section">, placeTba = true): boolean =>
  !isZSection(s) && (placeTba || !isTbaSection(s));

/** models.Z_ONLY: the end of the needs-attention reason of a request whose course has only Z sections. */
export const Z_ONLY = "and the scheduler does not place students in Z sections";
/** models.z_only_reason: "95-898 has only Z sections this term (Z1), and the scheduler does not place students in Z
 *  sections". One text per course, never a student's name. */
export const zOnlyReason = (course: string, letters: readonly string[]): string =>
  `${course} has only Z sections this term (${letters.join(", ")}), ${Z_ONLY}`;

/** engine.TBA_LEFT_OUT: the end of the needs-attention reason of a request the build left out. */
export const TBA_LEFT_OUT = "has no set time this term, and this build does not place students in classes with no time";
/** The whole reason, as the engine writes it: one text per course, never a student's name, so Needs attention shows
 *  one line per class. */
export const tbaLeftOut = (course: string): string => `${course} ${TBA_LEFT_OUT}`;
export const isTbaLeftOut = (reason: string): boolean => reason.endsWith(TBA_LEFT_OUT);

const keyOf = (s: Pick<Section, "course" | "section">) => `${s.course} ${s.section}`;

/** The sections with no set time that a build of `programs` ([] = every program) could place students in: the sections
 *  of each course an in-scope student still needs after exemptions and placements. The definite cores come from
 *  final-check.requirementsOf (the TS twin of models.Dataset.required_courses); each either-or group adds the course(s)
 *  the engine may place for it: a concrete pick, every alternative of a fill-by-seats group, the default-first course
 *  of an undecided cell (2026-11-20, the owner: a non-exempt student takes the first course), or the remaining members
 *  a first-only exempt student moves up to (fillOptions). A course a student is exempt from, or has picked one
 *  alternative of, is not asked about, so a program whose only student is fully exempt from its one TBA course raises
 *  nothing (review, 2026-11-20). Sorted keys; an empty list means the build has nothing to ask about. There is no
 *  Python twin (the question is browser-only): its needs source, group_state / required_courses, is parity-tested
 *  against groupState / requirementsOf. */
export function tbaClassesInBuild(
  dataset: Pick<Dataset, "sections" | "programs" | "students" | "exemptions"> & Partial<Pick<Dataset, "placementGroups" | "placements" | "exemptRules">>,
  programs: readonly string[],
): string[] {
  const scope = new Set(programs);
  const names = new Set(dataset.programs.filter((p) => scope.size === 0 || scope.has(p.name)).map((p) => p.name));
  const courses = new Set<string>();
  for (const st of dataset.students) {
    if (!names.has(st.program)) continue;
    for (const c of requirementsOf(dataset, st.andrewId, st.program).definite) courses.add(c);
    for (const g of groupsFor(dataset, st.program)) {
      const [state, pick] = groupState(dataset, st.andrewId, g);
      if (state === "pick") courses.add(pick);
      else if (state === "any") for (const c of g.courses) courses.add(c);
      else if (state === "remaining") for (const c of fillOptions(dataset, st.andrewId, g)) courses.add(c);
      else if (state === "") courses.add(g.courses[0]); // the undecided cell's default-first course
      // "exempt" and "neither" place nothing from the group; "replaced" is covered by the definite cores above
    }
  }
  // a Z section is never filled whatever the answer, so it is nothing to ask about
  return dataset.sections.filter((s) => courses.has(s.course) && isTbaSection(s) && !isZSection(s)).map(keyOf).sort();
}

export interface UnfillableRow {
  andrewId: string;
  key: string;
  /** "z": a Z section; "tba": no set time, and the term answered no */
  why: "z" | "tba";
}

/** webapi.rows_the_build_may_not_add: the result's rows in a section the build may not fill (buildMayFill) that are
 *  not kept rows. `kept` holds the kept rows as `${andrewId}|${course}|${key}` (the room gate's baseline in createRun,
 *  or the start rows the build kept). Empty for every engine build. */
export function rowsBuildMayNotAdd(
  sections: readonly Section[],
  assignments: readonly Assignment[],
  kept: ReadonlySet<string>,
  placeTba = true,
): UnfillableRow[] {
  const byKey = new Map(sections.map((s) => [keyOf(s), s]));
  const out: UnfillableRow[] = [];
  for (const [andrewId, course, key] of assignments) {
    const s = byKey.get(key);
    if (!s || buildMayFill(s, placeTba) || kept.has(`${andrewId}|${course}|${key}`)) continue;
    out.push({ andrewId, key, why: isZSection(s) ? "z" : "tba" });
  }
  return out.sort((a, b) => (a.andrewId + a.key < b.andrewId + b.key ? -1 : a.andrewId + a.key > b.andrewId + b.key ? 1 : 0));
}

/** The 400 (createRun) and the browser's refusal before it saves (build-schedule.ts, the Build page) for such a row. */
export const unfillableMessage = (row: UnfillableRow): string =>
  `This build placed a student in a class it does not use: ${row.key} (` +
  (row.why === "z" ? "a Z section" : "no set time, and this build does not place students in classes with no time") +
  "). The scheduler never does that, so the page sent something the build did not make. Build again.";
