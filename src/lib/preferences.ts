// 2026-11-20 (the build plan 4, and its order in 3.1): students' preferred courses. A Master sheet tab whose name
// contains "preference" lists one row per student per requirement: the Andrew ID and a course number or a section. The
// engine reads it at the convert with the exemptions cell reader (scheduler/preferences.py) and sends back only the
// rows the build may use (`preferences`) with a note for every row read (`preferenceNotes`, Upload shows them).
//
// The order is: an exemption, then a placement, then Erin's answer on Upload, then a preference, then the program's
// pick or a confirmed default. A preference is used only with the term's setting on ("Use students' preferred courses
// when nothing else decides", off until Erin confirms the rule). Then applyPreferences writes a course preference as an
// ordinary course_<C> = C mark for a student nothing else decides, before the picks (build-choices.ts
// datasetForBuild), and a preferred section is a soft wish the engine honours when the section has a seat, fits the
// student's week and keeps the sections even. A preference never overrides an exemption, a placement, a lock, a room,
// TBA or Z.
// Pure: no React, no Firebase (node --test). The Python twin is scheduler/preferences.py; the shared cases are
// tests/fixtures/preference_vectors.json.
import { COURSE_MARK } from "./choices";
import { exemptCourses, groupState, groupsFor, pairOf } from "./final-check";
import { buildMayFill, isTbaSection, isZSection } from "./section-kind";
import type { Assignment, Dataset, Term, VersionData } from "./types";

/** A stored value: a course number, or a course number and a section ("90-711", "90-711 B"). */
export const PREF_VALUE_RE = /^\d{2}-\d{3}( [A-Z][A-Z0-9]{0,3})?$/;
export const PREF_VALUE_MAX = 40;
export const PREFS_PER_STUDENT_MAX = 12;

export type PreferenceWhy =
  | "used"
  // review (2026-11-21): stored, but used only for a student the build moves off a course they are exempt from (the
  // Build page's answer "Just the named course" for that requirement); under "All of them" it is not used
  | "if_moved"
  | "unknown_student"
  | "unreadable"
  | "is_exempt_word"
  | "other_course"
  | "exempt"
  | "placed"
  | "asked"
  | "no_choice"
  | "no_section"
  | "two_values"
  | "too_many";

/** One row of a preferences tab as the convert judged it (scheduler/preferences.py check_preferences). Never the
 *  cell's text. Page state on Upload only: never stored. */
export interface PreferenceNote {
  andrewId: string;
  sheet: string;
  row: number;
  value: string;
  label: string;
  why: PreferenceWhy;
  where?: string;
  placed?: string;
  /** two_values: the tab of the other row, which may be another preferences tab */
  otherSheet?: string;
  otherRow?: number;
  cellWhy?: string;
}

/** The dataset's `preferences`, checked (store.ts): an object of Andrew ID to at most PREFS_PER_STUDENT_MAX values,
 *  each a course or a section key. Throws on any other shape; students with no value are left out. */
export function cleanPreferences(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("dataset.preferences must be an object.");
  const out: Record<string, string[]> = {};
  for (const [aid, values] of Object.entries(raw as Record<string, unknown>)) {
    if (!aid || aid.length > 64) throw new Error("dataset.preferences has an Andrew ID that is too long.");
    if (!Array.isArray(values) || values.length > PREFS_PER_STUDENT_MAX) {
      throw new Error(`dataset.preferences holds at most ${PREFS_PER_STUDENT_MAX} values per student.`);
    }
    for (const v of values) {
      if (typeof v !== "string" || v.length > PREF_VALUE_MAX || !PREF_VALUE_RE.test(v)) {
        throw new Error("dataset.preferences values must be a course such as 90-707 or a section such as 90-707 A.");
      }
    }
    if (values.length) out[aid] = [...(values as string[])];
  }
  return out;
}

/** The (student, course) pairs the build keeps locked from the head (pairOf keys); empty when locks are not kept. */
export function lockedPairsOf(head: Pick<VersionData, "assignments"> | null | undefined, keepLocks: boolean): Set<string> {
  if (!keepLocks || !head) return new Set();
  return new Set(head.assignments.filter((a) => a[3]).map((a) => pairOf(a[0], a[1])));
}

/** The term's setting: true only when it was turned on. */
export const preferencesSettingOf = (term: Partial<Pick<Term, "settingsDefaults">> | null | undefined): boolean =>
  term?.settingsDefaults?.usePreferences === true;

export const preferencesOf = (ds: Pick<Dataset, "preferences"> | null | undefined, aid: string): string[] =>
  ds?.preferences?.[aid] ?? [];

export const prefCount = (ds: Pick<Dataset, "preferences"> | null | undefined): number =>
  Object.values(ds?.preferences ?? {}).reduce((n, v) => n + v.length, 0);

const courseOf = (value: string) => value.split(" ")[0];

/** The dataset with each course preference written as a course_<C> = C mark (scheduler/preferences.py
 *  apply_preferences): only with `use`, only for a student whose either-or requirement holding C nothing decides yet
 *  (no exemption, no mark, no pick, no answer written as a mark), who holds no locked row of it (`locked`: pairOf
 *  keys, lockedPairsOf), and only when C has a section that is not Z and has a meeting time (what Erin's pick buttons
 *  offer). One course per requirement still holds: the first value wins. A student moved off a course they are exempt
 *  from ("Just the named course") is not marked: the engine tries their preferred course first (engine._preferred).
 *  The SAME object when nothing changes; the input is never changed. */
export function applyPreferences(ds: Dataset, prefs: { use: boolean; locked: ReadonlySet<string> }): Dataset {
  if (!prefs.use || !ds.preferences || !Object.keys(ds.preferences).length) return ds;
  // only a course Erin could pick on Upload: a section that is not Z and has a meeting time (choices.ts
  // notOfferedTitle). A Z-only or TBA-only course would tie the student to a course the build may not fill
  const offered = new Set(ds.sections.filter((s) => !isZSection(s) && !isTbaSection(s)).map((s) => s.course));
  const program = new Map(ds.students.map((s) => [s.andrewId, s.program]));
  let out: Dataset | null = null;
  for (const aid of Object.keys(ds.preferences).sort()) {
    const prog = program.get(aid);
    if (prog === undefined) continue;
    for (const value of ds.preferences[aid]) {
      const course = courseOf(value);
      for (const g of groupsFor(ds, prog)) {
        if (!g.courses.includes(course)) continue;
        // nothing deciding the requirement yet ("") -> the preference becomes the pick. A student exempt from the named
        // course under "Just the named course" ("remaining") gets no mark here (review, 2026-11-21): the engine tries
        // their preferred course first while it has a seat and keeps the others as alternatives (engine._preferred),
        // so a full preferred course never leaves them with none.
        if (groupState(out ?? ds, aid, g)[0] !== "") continue;
        if (g.courses.some((c) => prefs.locked.has(pairOf(aid, c)))) continue;
        if (!offered.has(course)) continue;
        out ??= { ...ds, placements: structuredClone(ds.placements ?? {}) };
        (out.placements![aid] ??= {})[`${COURSE_MARK}${course}`] = course;
      }
    }
  }
  return out ?? ds;
}

/** "andrewId|course" -> the preferred section key, for every value with a section on the courses tab
 *  (scheduler/preferences.py wished_sections). */
export function wishedSections(ds: Pick<Dataset, "preferences" | "sections" | "students">): Record<string, string> {
  const keys = new Set(ds.sections.map((s) => `${s.course} ${s.section}`));
  const ids = new Set(ds.students.map((s) => s.andrewId));
  const out: Record<string, string> = {};
  for (const [aid, values] of Object.entries(ds.preferences ?? {})) {
    if (!ids.has(aid)) continue;
    for (const v of values) {
      const k = `${aid}|${courseOf(v)}`;
      if (v.includes(" ") && keys.has(v) && !(k in out)) out[k] = v;
    }
  }
  return out;
}

export type PreferenceStatus = "off" | "met" | "other_section" | "other_course" | "other_remaining" | "not_placed" | "not_a_choice" | "not_offered";

/** How one preference fared in a version (Review): `used` is the run's own setting (run.settings.usePreferences).
 *  "not_placed": the student holds no course of the requirement and is not exempt from it (the build left them
 *  unplaced, see Needs attention); "other_course" only when another course of the requirement is held, or an
 *  exemption waives it; "other_remaining" (2026-11-21) when a student moved off a course they are exempt from holds
 *  another course of it, because the preferred one had no seat or no section that fit the week. */
export function preferenceStatus(
  ds: Pick<Dataset, "sections" | "students" | "programs"> & Partial<Pick<Dataset, "placementGroups" | "exemptions" | "placements" | "exemptRules">>,
  aid: string,
  value: string,
  assignments: readonly Assignment[],
  used: boolean,
  placeTba = true,
): { status: PreferenceStatus; has?: string; course: string; program: string; locked?: boolean; unfillable?: boolean } {
  const course = courseOf(value);
  const program = ds.students.find((s) => s.andrewId === aid)?.program ?? "";
  if (!used) return { status: "off", course, program };
  if (!ds.sections.some((s) => s.course === course)) return { status: "not_offered", course, program };
  const mine = assignments.filter((a) => a[0] === aid);
  const row = mine.find((a) => a[1] === course);
  if (row) {
    if (!value.includes(" ") || row[2] === value) return { status: "met", has: row[2], course, program };
    // why the wish was not met, where it is known: the held row is locked, or the build never fills the wanted section
    // (a Z section, or one with no meeting time while the run did not place students in such classes; `placeTba`)
    const wanted = ds.sections.find((s) => `${s.course} ${s.section}` === value);
    const unfillable = !!wanted && !buildMayFill(wanted, placeTba);
    return { status: "other_section", has: row[2], course, program, ...(row[3] ? { locked: true } : {}), ...(unfillable ? { unfillable: true } : {}) };
  }
  const group = groupsFor(ds, program).find((g) => g.courses.includes(course));
  if (!group && !value.includes(" ")) return { status: "not_a_choice", course, program };
  const courses = group ? group.courses : [course];
  // groupState needs the student's program (students) and the saved answer for the cell (exemptRules) to tell a first-only
  // "remaining" student (exempt from the named course but moved UP to a remaining one, so NOT waived) from a whole
  // exemption; without them it would read "remaining" as "exempt" and hide an unplaced student behind "other_course".
  const view = { exemptions: ds.exemptions ?? {}, placements: ds.placements, students: ds.students, exemptRules: ds.exemptRules };
  const state = group ? groupState(view, aid, group)[0] : "";
  const exempt = group ? state === "exempt" : exemptCourses(view, aid).has(course);
  const other = mine.find((a) => courses.includes(a[1]));
  if (!exempt && !other) return { status: "not_placed", course, program };
  // review (2026-11-21): a student moved off a course they are exempt from ("Just the named course") whose preferred
  // course the build tried first but could not use (no seat left, or no section fit the week): another course of it
  if (state === "remaining" && other && !exemptCourses(view, aid).has(course)) return { status: "other_remaining", has: other[2], course, program };
  return { status: "other_course", course, program };
}

// ---------- words ----------
export const POLICY_LABEL = "Use students' preferred courses when nothing else decides";

export function policyWords(on: boolean, count: number, frozen = false): string[] {
  const lines = [
    on
      ? "On. A preference picks the course of an either-or requirement only when nothing else decides it: no exemption, no placement and no answer on Upload. For a student moved off a course they are exempt from (Just the named course), the build tries the preferred course first while it has a seat, then spreads them evenly. A preferred section is used when it has a seat, fits the student's week and keeps the sections even."
      : "Off. Preferences are read and shown, but the build does not use them. Turn this on once the program office confirms the rule.",
    count ? `${count} ${count === 1 ? "preference is" : "preferences are"} on file for this term.` : "No preferences are on file for this term.",
  ];
  if (frozen) lines.push("This term is closed: the setting is not saved.");
  return lines;
}

export const uploadHeadline = (read: number, used: number, tabs: readonly string[]): string =>
  `Preferences: ${read} read from ${tabs.join(", ")}. ${used} can be used; ${read - used} ${read - used === 1 ? "is" : "are"} not used.`;

export const UPLOAD_OFF_LINE = "The build uses them only when the Build page's policy is on (2. Policies).";
export const UPLOAD_RELOAD_LINE = "Convert again to see the rows that are not used.";
/** Review (2026-11-21): the rows stored for a student marked exempt from another course of the requirement (if_moved). */
export const ifMovedLine = (count: number): string =>
  `${count} of them ${count === 1 ? "is" : "are"} for a student marked exempt from another course of the requirement: used only if that requirement's answer on the Build page is "Just the named course".`;
export const storedHeadline = (count: number): string =>
  `Preferences: ${count} on file for this term.`;

export function noteWhy(n: Pick<PreferenceNote, "andrewId" | "value" | "label" | "why" | "where" | "placed" | "otherRow"> & Partial<Pick<PreferenceNote, "sheet" | "otherSheet">>): string {
  switch (n.why) {
    case "used":
      return "Can be used.";
    case "if_moved":
      return `The student is exempt from another course of ${n.label}. Used only if that requirement's answer on the Build page is "Just the named course".`;
    case "unknown_student":
      return `${n.andrewId} is not on the Students tab.`;
    case "unreadable":
      return "We cannot read this cell as a course or a section.";
    case "is_exempt_word":
      return "A preference cannot be an exemption. Put exemptions on the exemptions tab.";
    case "other_course":
      return `${n.value} is not one of the courses for ${n.label}.`;
    case "exempt":
      return `The student is exempt from ${n.label}. The exemption stands; the preference is not used.`;
    case "placed":
      return `${n.where} places the student in ${n.placed}. The placement stands; the preference is not used.`;
    case "asked":
      return `Upload asks about this student's ${n.label} cells first. Your answer stands; the preference is not used.`;
    case "no_choice":
      return `${n.value} is the only course for this requirement, so there is nothing to choose. Name a section to prefer one.`;
    case "no_section":
      return `${n.value} is not a section on the courses tab.`;
    case "two_values":
      return `The student has a different preference for ${n.label} on ${n.otherSheet && n.otherSheet !== n.sheet ? `${n.otherSheet} ` : ""}row ${n.otherRow}. Neither is used.`;
    case "too_many":
      return `The student has more than ${PREFS_PER_STUDENT_MAX} preferences. The rest are not used.`;
  }
}

/** One note as a line: "test004: Statistics preferences row 3 prefers 90-711. The student is exempt ..." */
export function noteWords(n: PreferenceNote): string {
  const lead = n.value ? `${n.andrewId}: ${n.sheet} row ${n.row} prefers ${n.value}. ` : `${n.andrewId}: ${n.sheet} row ${n.row}. `;
  return lead + noteWhy(n);
}

export const tabNotRead = (sheet: string): string =>
  `${sheet} was not read. A preferences tab needs an Andrew ID column and a Preference column (a course such as 90-707, or a section such as 90-707 A).`;

export function reviewLine(value: string, s: ReturnType<typeof preferenceStatus>): string {
  switch (s.status) {
    case "off":
      return `Prefers ${value}. The build does not use preferences (Build page, 2. Policies).`;
    case "met":
      return `Prefers ${value}. Has it.`;
    case "other_section":
      if (s.locked) return `Prefers ${value}. In ${s.has}: that row is locked.`;
      if (s.unfillable) return `Prefers ${value}. In ${s.has}: the build does not place students in ${value}.`;
      return `Prefers ${value}. In ${s.has}: the preferred section had no seat, did not fit the week, or would have made the sections uneven.`;
    case "other_course":
      return `Prefers ${value}. Not used: an exemption, a placement, an answer on Upload or a locked row decides this requirement.`;
    case "other_remaining":
      return `Prefers ${value}. In ${s.has}: ${s.course} had no seat left or no section that fit the week.`;
    case "not_placed":
      return `Prefers ${value}. Not placed in this requirement: see Needs attention.`;
    case "not_a_choice":
      return `Prefers ${value}. Not used: ${s.program} has no choice that includes ${s.course}.`;
    case "not_offered":
      return `Prefers ${value}. Not used: ${s.course} has no sections this term.`;
  }
}

export const PREFERENCES_CHANGED = "The setting for students' preferred courses changed. Build again.";

/** The convert's notes (camelCase), kept only when well formed; at most `max`. */
export function cleanNotes(raw: unknown, max = 2000): PreferenceNote[] {
  if (!Array.isArray(raw)) return [];
  const out: PreferenceNote[] = [];
  for (const x of raw.slice(0, max)) {
    const o = (x ?? {}) as Record<string, unknown>;
    if (typeof o.andrewId !== "string" || typeof o.sheet !== "string" || typeof o.row !== "number" || typeof o.why !== "string") continue;
    out.push({
      andrewId: o.andrewId,
      sheet: o.sheet,
      row: o.row,
      value: typeof o.value === "string" ? o.value : "",
      label: typeof o.label === "string" ? o.label : "",
      why: o.why as PreferenceWhy,
      ...(typeof o.where === "string" ? { where: o.where } : {}),
      ...(typeof o.placed === "string" ? { placed: o.placed } : {}),
      ...(typeof o.otherSheet === "string" ? { otherSheet: o.otherSheet } : {}),
      ...(typeof o.otherRow === "number" ? { otherRow: o.otherRow } : {}),
      ...(typeof o.cellWhy === "string" ? { cellWhy: o.cellWhy } : {}),
    });
  }
  return out;
}
