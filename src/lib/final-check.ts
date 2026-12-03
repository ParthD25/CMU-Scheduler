// Pure (no Firebase; node:test, browser and server): the checks a run must pass before it is marked final, as TS
// ports of the engine's independent checks. Time conflicts port metrics.hard_conflicts; "required courses" ports
// models.Dataset.required_courses / unresolved_placements, so a "course A or course B" group counts as ONE
// requirement satisfied by any of its alternatives (an exam placement, Erin's pick, "either", or the engine's own
// "choice needed" / "neither offered" row). Counting every listed alternative as a core is what reported
// "794 required course(s) are neither placed nor listed as unplaced" on a run with 38 genuinely unplaced students.
import { courseMarks, placementOf } from "./choices";
import type { Assignment, Dataset, PlacementGroup, Unplaced } from "./types";

type Sec = Dataset["sections"][number];
export const sectionMap = (ds: Pick<Dataset, "sections">) => new Map(ds.sections.map((s) => [`${s.course} ${s.section}`, s]));
const minis = (m: string) => (m === "F" ? ["1", "2"] : [m]);
const meetingDays = (m: { days?: string } | null | undefined) => (typeof m?.days === "string" ? m.days : "");
/** models.PERMITTED_OVERLAP_DAYS (the owner's rule, 2026-11-05): an overlap on a Friday is allowed; Monday to Thursday
 *  (and a weekend day) it is a time conflict. Day letters (R = Thursday), not the mini code "F". */
export const PERMITTED_OVERLAP_DAYS = "F";
/** models.Section.overlap_days: every day the two sections meet at once while sharing a mini. */
export function overlapDays(a: Pick<Sec, "mini" | "meetings">, b: Pick<Sec, "mini" | "meetings">): string[] {
  if (!minis(a.mini).some((m) => minis(b.mini).includes(m))) return [];
  const out = new Set<string>();
  for (const x of a.meetings ?? []) {
    for (const y of b.meetings ?? []) {
      if (!(x.start < y.end && y.start < x.end)) continue;
      for (const d of meetingDays(x)) if (meetingDays(y).includes(d)) out.add(d);
    }
  }
  return [...out];
}
/** models.Section.conflicts_with: an overlap on a day that is not permitted. */
export const clash = (a: Pick<Sec, "mini" | "meetings">, b: Pick<Sec, "mini" | "meetings">) =>
  overlapDays(a, b).some((d) => !PERMITTED_OVERLAP_DAYS.includes(d));
/** models.Section.friday_overlap_with: the sections overlap on a Friday (allowed, reported on its own). */
export const fridayOverlap = (a: Pick<Sec, "mini" | "meetings">, b: Pick<Sec, "mini" | "meetings">) =>
  overlapDays(a, b).some((d) => PERMITTED_OVERLAP_DAYS.includes(d));

function pairs(ds: Pick<Dataset, "sections">, assignments: readonly Assignment[], test: (a: Sec, b: Sec) => boolean) {
  const secs = sectionMap(ds);
  const by = new Map<string, string[]>();
  for (const [aid, , key] of assignments) {
    if (!by.has(aid)) by.set(aid, []);
    by.get(aid)!.push(key);
  }
  const out: [string, string, string][] = [];
  for (const [aid, keys] of by) {
    keys.sort();
    for (let i = 0; i < keys.length; i++) {
      for (let j = i + 1; j < keys.length; j++) {
        const a = secs.get(keys[i]);
        const b = secs.get(keys[j]);
        if (a && b && test(a, b)) out.push([aid, keys[i], keys[j]]);
      }
    }
  }
  return out;
}

/** metrics.hard_conflicts: [andrewId, sectionA, sectionB] for every pair that overlaps Monday to Thursday. */
export function hardConflicts(ds: Pick<Dataset, "sections">, assignments: readonly Assignment[]): [string, string, string][] {
  return pairs(ds, assignments, clash);
}

/** metrics.friday_overlaps: the permitted Friday overlaps, counted apart from the time conflicts. */
export function fridayOverlaps(ds: Pick<Dataset, "sections">, assignments: readonly Assignment[]): [string, string, string][] {
  return pairs(ds, assignments, fridayOverlap);
}

/** The time conflicts `after` has that `before` did not (2026-11-05, the server's gate on a save): every clashing
 *  pair of a student's rows in `after` whose pair is not already in `before`, for `students` only when given. A pair
 *  that was there before (an accepted conflict, a locked Master pair) is never counted again; only a save that puts a
 *  student into a new Monday-to-Thursday overlap is. */
export function newConflicts(
  ds: Pick<Dataset, "sections">,
  before: readonly Assignment[],
  after: readonly Assignment[],
  students?: Iterable<string>,
): [string, string, string][] {
  const only = students ? new Set(students) : null;
  const mine = (rows: readonly Assignment[]) => (only ? rows.filter((r) => only.has(r[0])) : rows);
  const had = new Set(hardConflicts(ds, mine(before)).map((c) => c.join("\u0000")));
  return hardConflicts(ds, mine(after)).filter((c) => !had.has(c.join("\u0000")));
}

/** "x00000001: 95-703 C and 95-891 A meet at the same time Monday to Thursday (and 2 more)": the one spelling of the
 *  first clash a refusal names, with how many more there are (2026-11-05 cleanup: build-schedule.ts
 *  clashingResultMessage and store.ts runConflictMessage / newConflictMessage each spelt it). Each caller adds its own
 *  lead-in, rule and tail, so their pinned wording is unchanged. */
export function clashSentence(found: readonly [string, string, string][]): string {
  const [aid, a, b] = found[0];
  const more = found.length > 1 ? ` (and ${found.length - 1} more)` : "";
  return `${aid}: ${a} and ${b} meet at the same time Monday to Thursday${more}`;
}

/** The owner's rule (2026-11-05) as every refusal states it; the caller finishes the sentence. */
export const NEVER_SAVED = "A Monday-to-Thursday overlap is never saved";

/** metrics.unresolved_times: [andrewId, section] for every placement in a section with no meeting time (TBA). */
export function unresolvedTimes(ds: Pick<Dataset, "sections">, assignments: readonly Assignment[]): [string, string][] {
  const secs = sectionMap(ds);
  return assignments
    .filter(([, , key]) => {
      const s = secs.get(key);
      return !!s && !(s.meetings ?? []).length;
    })
    .map(([aid, , key]) => [aid, key] as [string, string])
    .sort((x, y) => (x[0] + x[1]).localeCompare(y[0] + y[1]));
}

/** A group's courses as a set, spelt one way (the same set of courses in any order gives the same text). */
const courseSet = (g: Pick<PlacementGroup, "courses">): string => [...new Set(g.courses)].sort().join("\u0000");

/** Whether `g` applies to `program`: named for it (or for no program), its curriculum listing two or more members. */
const appliesTo = (g: PlacementGroup, program: string, cores: ReadonlySet<string>): boolean =>
  (!g.programs?.length || g.programs.includes(program)) && g.courses.filter((c) => cores.has(c)).length >= 2;

/** models.Dataset.groups_for (2026-11-05: no built-in groups): this term's choice groups named for the program (or for
 *  no program) that its curriculum lists two or more members of. Another program's OR never applies. Round 5 (review,
 *  2026-11-22): one requirement per program and set of courses. A dataset saved before the convert read a program's
 *  repeated cell once holds a group for each listing (90-819; 95-888 and 95-888; 90-819), and each undecided group
 *  added its first course, so a student got both courses of one cell. The program now reads such a cell once, as
 *  listed first: a later group with the same set of courses is left out (repeatedGroups names it). The groups stay as
 *  saved, so every other program reads them as before: nothing is merged across programs. */
export function groupsFor(ds: Pick<Dataset, "programs"> & Partial<Pick<Dataset, "placementGroups">>, program: string): PlacementGroup[] {
  const cores = new Set(ds.programs.find((p) => p.name === program)?.coreCourses ?? []);
  const seen = new Set<string>();
  return (ds.placementGroups ?? []).filter((g) => {
    if (!appliesTo(g, program, cores) || seen.has(courseSet(g))) return false;
    seen.add(courseSet(g));
    return true;
  });
}

/** models.Dataset.repeated_groups: for every program (dataset order), each group groupsFor leaves out (`again`) with the
 *  group of the same set of courses it reads instead (`first`), in the groups' saved order. Empty for every dataset the
 *  convert writes now. The build says so in a warning (models.repeated_groups_notes). */
export function repeatedGroups(ds: Pick<Dataset, "programs"> & Partial<Pick<Dataset, "placementGroups">>): { program: string; first: PlacementGroup; again: PlacementGroup }[] {
  const out: { program: string; first: PlacementGroup; again: PlacementGroup }[] = [];
  for (const p of ds.programs) {
    const cores = new Set(p.coreCourses);
    const first = new Map<string, PlacementGroup>();
    for (const g of ds.placementGroups ?? []) {
      if (!appliesTo(g, p.name, cores)) continue;
      const read = first.get(courseSet(g));
      if (read) out.push({ program: p.name, first: read, again: g });
      else first.set(courseSet(g), g);
    }
  }
  return out;
}

/** models.Dataset.sets_for (2026-11-20, the build plan 3.6): the one definition of "an either-or set that applies to
 *  this student". The program's own groups (groupsFor), plus each other term group where the program's curriculum
 *  lists exactly one member and the student's Master marks cross inside the group (a mark under one member's column
 *  whose value is another member: what an answered "the Curriculum map lists one course, the sheet another" question
 *  writes). `program` defaults to the student's own. Nothing a build requires reads it. */
export function setsFor(
  ds: Pick<Dataset, "programs"> & Partial<Pick<Dataset, "placementGroups" | "placements" | "students">>,
  andrewId: string,
  program?: string,
): PlacementGroup[] {
  const prog = program ?? ds.students?.find((s) => s.andrewId === andrewId)?.program;
  if (prog === undefined) return [];
  const own = groupsFor(ds, prog);
  const cores = new Set(ds.programs.find((p) => p.name === prog)?.coreCourses ?? []);
  const marks = courseMarks(ds.placements?.[andrewId]);
  const out = [...own];
  for (const g of ds.placementGroups ?? []) {
    if (own.includes(g) || g.courses.filter((c) => cores.has(c)).length !== 1) continue;
    if ([...marks].some(([c, m]) => g.courses.includes(c) && g.courses.includes(m) && m !== c)) out.push(g);
  }
  return out;
}

/** One student in two (or more) courses of one either-or set: the courses in the set's order, their section keys, and
 *  `key` "aid|90-711+90-777", the spelling Mark final's confirmation names. */
export interface SecondAlternative {
  andrewId: string;
  courses: string[];
  keys: string[];
  key: string;
}

/** Every student `assignments` hold in two or more courses of one either-or set that applies to them (setsFor), by
 *  student; each held combination once. Twin: validator.second_alternative_pairs (re-exported by validator.ts). */
export function secondAlternativePairs(ds: Pick<Dataset, "programs"> & Partial<Pick<Dataset, "placementGroups" | "placements" | "students">>, assignments: readonly Assignment[]): SecondAlternative[] {
  const weeks = new Map<string, Map<string, string>>();
  for (const [aid, course, key] of assignments) {
    if (!weeks.has(aid)) weeks.set(aid, new Map());
    weeks.get(aid)!.set(course, key);
  }
  const out: SecondAlternative[] = [];
  for (const aid of [...weeks.keys()].sort()) {
    const week = weeks.get(aid)!;
    const seen = new Set<string>();
    for (const g of setsFor(ds, aid)) {
      const held = g.courses.filter((c) => week.has(c));
      const key = `${aid}|${held.join("+")}`;
      if (held.length < 2 || seen.has(key)) continue;
      seen.add(key);
      out.push({ andrewId: aid, courses: held, keys: held.map((c) => week.get(c)!), key });
    }
  }
  return out;
}

type PlacementView = Pick<Dataset, "exemptions"> & Partial<Pick<Dataset, "placements">>;

/** models.Dataset.exempt_courses: the courses the files mark EXEMPT for the student, each once (no siblings). */
export function exemptCourses(ds: PlacementView, andrewId: string): Set<string> {
  const out = new Set(ds.exemptions[andrewId] ?? []);
  for (const [c, m] of courseMarks(ds.placements?.[andrewId])) if (m.toUpperCase() === "EXEMPT") out.add(c);
  return out;
}

export type GroupState = "exempt" | "pick" | "replaced" | "remaining" | "any" | "neither" | "";

/** models.EXEMPT_WHOLE / EXEMPT_FIRST_ONLY (2026-11-20, the owner): the saved answer for one multi-course either-or
 *  cell of one program. "whole" = a student marked exempt takes NONE of the courses (the pre-2026-11-20 rule);
 *  "first_only" = they skip the named course and move up to one of the remaining members (group state "remaining"). */
export const EXEMPT_WHOLE = "whole";
export const EXEMPT_FIRST_ONLY = "first_only";

/** models.EXEMPT_KEY_* (2026-11-20, the owner: "the saved answer is tied to that cell's exact course list"): the key of
 *  one saved answer is the program, "|", then the cell's courses in cell order joined by ";", for example
 *  "MSISPM|90-707;90-711;90-777". A program with two multi-course cells has two answers; a cell the Curriculum map
 *  changed (a course added, removed or moved) has a new key, so its old answer no longer applies and the build asks
 *  again. tests/fixtures/either_or_vectors.json pins the format for both languages. */
export const EXEMPT_KEY_SEP = "|";
export const EXEMPT_COURSE_SEP = ";";
const EXEMPT_KEY_PROGRAM_MAX = 40;
const EXEMPT_KEY_COURSE_MAX = 20;
const EXEMPT_KEY_COURSES_MAX = 12;
export const EXEMPT_KEY_MAX = 300;

/** models.exempt_rule_key: the saved exempt answer's key for one program's either-or cell. */
export const exemptRuleKey = (program: string, courses: readonly string[]): string =>
  `${program}${EXEMPT_KEY_SEP}${courses.join(EXEMPT_COURSE_SEP)}`;

/** models.parse_exempt_rule_key: { program, courses } for a well-formed key, else null. Split at the LAST "|": a
 *  program of 1-40 characters, then 2-12 courses of 1-20 characters each (a single-course requirement never has an
 *  answer), the whole at most 300 characters, no blank part. */
export function parseExemptRuleKey(key: unknown): { program: string; courses: string[] } | null {
  if (typeof key !== "string" || !key || key.length > EXEMPT_KEY_MAX) return null;
  const at = key.lastIndexOf(EXEMPT_KEY_SEP);
  if (at < 0) return null;
  const program = key.slice(0, at);
  const courses = key.slice(at + 1).split(EXEMPT_COURSE_SEP);
  if (!program.trim() || program.length > EXEMPT_KEY_PROGRAM_MAX) return null;
  if (courses.length < 2 || courses.length > EXEMPT_KEY_COURSES_MAX) return null;
  if (courses.some((c) => !c.trim() || c.length > EXEMPT_KEY_COURSE_MAX)) return null;
  return { program, courses };
}

/** models.Dataset.exempt_rule_for: the saved answer for one program's cell, looked up by the exact course list ("whole"
 *  when none is stored for that key: never answered, or the map changed the cell since; the build asks again). */
export function exemptRuleFor(ds: Partial<Pick<Dataset, "exemptRules">>, program: string, courses: readonly string[]): string {
  const rule = ds.exemptRules?.[exemptRuleKey(program, courses)];
  return rule === EXEMPT_FIRST_ONLY ? EXEMPT_FIRST_ONLY : EXEMPT_WHOLE;
}

/** models.Dataset.group_state: how one choice group of the student is settled. A member pick wins (never one naming a
 *  course the student is exempt from); otherwise a student
 *  exempt from a member is spread over the remaining members under "first_only" ("remaining") or waived under "whole"
 *  ("exempt"), by the saved answer for THIS cell of the student's program (exemptRuleFor, keyed by g's exact course
 *  list). The default-to-first for an undecided ("") group is applied by requirementsOf / the engine, not here, so
 *  a preference the app writes before the build still sees "". `program` is the student's own (looked up when given a
 *  student list); without it "whole" is assumed (the exempt-rule branch cannot upgrade an exemption to "remaining"). */
export function groupState(
  ds: PlacementView & Partial<Pick<Dataset, "exemptRules" | "students">>,
  andrewId: string,
  g: PlacementGroup,
): [GroupState, string] {
  const exempt = exemptCourses(ds, andrewId);
  const marks = courseMarks(ds.placements?.[andrewId]);
  const choice = (placementOf(ds.placements?.[andrewId], g.id) ?? "").trim();
  // a pick of a course the student is exempt FROM is not a pick (review, 2026-11-20): the exemption decides, so the
  // engine and requirementsOf never disagree about a requirement nobody places
  if (g.courses.includes(choice) && !exempt.has(choice)) return ["pick", choice];
  let replaced = "";
  for (const c of g.courses) {
    const m = marks.get(c) ?? "";
    if (g.courses.includes(m)) {
      if (!exempt.has(m)) return ["pick", m];
      continue;
    }
    if (m && m.toUpperCase() !== "EXEMPT" && !replaced) replaced = m;
  }
  if (choice.toUpperCase() === "EXEMPT" || g.courses.some((c) => exempt.has(c))) {
    const remaining = g.courses.filter((c) => !exempt.has(c));
    const program = ds.students?.find((s) => s.andrewId === andrewId)?.program;
    if (choice.toUpperCase() !== "EXEMPT" && remaining.length && program !== undefined
        && exemptRuleFor(ds, program, g.courses) === EXEMPT_FIRST_ONLY) {
      return ["remaining", ""];
    }
    return ["exempt", ""];
  }
  if (replaced) return ["replaced", replaced];
  if (choice === "ANY") return ["any", ""];
  if (choice === "NONE") return ["neither", ""];
  return ["", ""];
}

/** models.Dataset.fill_options: the members the engine may spread the student over for a "remaining" (first_only) group
 *  (the ones they are not exempt from, in cell order), or every member otherwise. */
export function fillOptions(ds: PlacementView & Partial<Pick<Dataset, "exemptRules" | "students">>, andrewId: string, g: PlacementGroup): string[] {
  if (groupState(ds, andrewId, g)[0] === "remaining") {
    const exempt = exemptCourses(ds, andrewId);
    return g.courses.filter((c) => !exempt.has(c));
  }
  return [...g.courses];
}

/** models.Dataset.exempt_named: the courses of a multi-course cell the student is marked exempt FROM, in cell order,
 *  when the saved answer for the cell decides what they take: no member pick, not a group-wide EXEMPT, and at least one
 *  course left that they are not exempt from. [] otherwise (a single-course requirement, nothing exempt, a pick, or
 *  exempt from every member: then the answer changes nothing). */
export function exemptNamed(ds: PlacementView & Partial<Pick<Dataset, "exemptRules" | "students">>, andrewId: string, g: PlacementGroup): string[] {
  if (g.courses.length < 2) return [];
  const choice = (placementOf(ds.placements?.[andrewId], g.id) ?? "").trim();
  const state = groupState(ds, andrewId, g)[0];
  if (choice.toUpperCase() === "EXEMPT" || (state !== "exempt" && state !== "remaining")) return [];
  const exempt = exemptCourses(ds, andrewId);
  const named = g.courses.filter((c) => exempt.has(c));
  return named.length < g.courses.length ? named : [];
}

/** models.Dataset.replacements: definite cores a Master cell replaces with another course. */
export function replacementsOf(ds: PlacementView & Pick<Dataset, "programs"> & Partial<Pick<Dataset, "placementGroups">>, andrewId: string, program: string): Map<string, string> {
  const prog = ds.programs.find((p) => p.name === program);
  const out = new Map<string, string>();
  if (!prog) return out;
  const inGroups = new Set(groupsFor(ds, program).flatMap((g) => g.courses));
  for (const [c, m] of courseMarks(ds.placements?.[andrewId])) {
    if (m.toUpperCase() !== "EXEMPT" && m !== c && prog.coreCourses.includes(c) && !inGroups.has(c)) out.set(c, m);
  }
  return out;
}

export interface Requirements {
  /** Definite cores: program cores minus exemptions minus every course of an applying group. */
  definite: string[];
  /** One entry per applying group that is neither exempt nor EXEMPT: satisfied by any of its courses. */
  groups: { courses: string[]; pick: string }[];
}

/** What one student must end up with (placed or listed as unplaced), as the engine sees it. The parameter is the subset
 *  requirementsOf reads, so a caller with a dataset view (section-kind.tbaClassesInBuild) can pass it without a cast; a
 *  full Dataset still satisfies it (missingRequiredDetail). It stays the TS twin of models.Dataset.required_courses. */
export function requirementsOf(
  ds: Pick<Dataset, "programs" | "exemptions"> & Partial<Pick<Dataset, "placements" | "placementGroups" | "students" | "exemptRules">>,
  andrewId: string,
  program: string,
): Requirements {
  const prog = ds.programs.find((p) => p.name === program);
  if (!prog) return { definite: [], groups: [] };
  const exempt = exemptCourses(ds, andrewId);
  const placed = ds.placements?.[andrewId];
  const groupCourses = new Set<string>();
  const groups: Requirements["groups"] = [];
  const extra: string[] = [];
  for (const g of groupsFor(ds, program)) {
    for (const c of g.courses) groupCourses.add(c);
    const [state, course] = groupState(ds, andrewId, g);
    if (state === "exempt") continue;
    if (state === "replaced") {
      if (!exempt.has(course)) extra.push(course);
      continue;
    }
    groups.push({ courses: [...g.courses], pick: state === "pick" ? course : (placementOf(placed, g.id) ?? "").trim() });
  }
  const replaced = replacementsOf(ds, andrewId, program);
  for (const m of replaced.values()) if (!exempt.has(m)) extra.push(m);
  const definite = prog.coreCourses.filter((c) => !exempt.has(c) && !groupCourses.has(c) && !replaced.has(c));
  for (const c of extra) if (!definite.includes(c)) definite.push(c);
  return { definite, groups };
}

export const pairOf = (aid: string, course: string) => `${aid}\u0000${course}`;
export const requirementDropKey = (aid: string, courses: readonly string[]): string =>
  JSON.stringify([aid, [...new Set(courses)].sort()]);

export interface MissingRequired {
  count: number;
  /** "s0000001 90-707" or "s0000001 90-707 or 90-711": the first few, for the message. */
  examples: string[];
}

/** overrides.validate_schedule's missing-course check: requirements of students in the run's scope (its programs,
 *  [] = all, plus anyone with a row) that are neither assigned nor listed as unplaced. */
export function missingRequiredDetail(ds: Dataset, programs: readonly string[], a: readonly Assignment[], u: readonly Unplaced[], confirmedDrops: readonly string[] = []): MissingRequired {
  const have = new Set([...a, ...u].map((r) => pairOf(r[0], r[1])));
  const inRun = new Set([...a, ...u].map((r) => r[0]));
  const dropped = new Set(confirmedDrops);
  let count = 0;
  const examples: string[] = [];
  const miss = (aid: string, label: string) => {
    count++;
    if (examples.length < 3) examples.push(`${aid} ${label}`);
  };
  for (const s of ds.students) {
    if (programs.length && !programs.includes(s.program) && !inRun.has(s.andrewId)) continue;
    const req = requirementsOf(ds, s.andrewId, s.program);
    for (const c of req.definite) if (!have.has(pairOf(s.andrewId, c)) && !dropped.has(requirementDropKey(s.andrewId, [c]))) miss(s.andrewId, c);
    // review (2026-11-21): the example names only the courses the student may take, never one they are exempt from
    // (under "Just the named course" these are fillOptions, as overrides.validate_schedule names them)
    const exempt = exemptCourses(ds, s.andrewId);
    // round 4 (2026-11-21; overrides.validate_schedule does the same): once per student and course list. Two cells of
    // one program that leave a student the same courses are met by the one course, so they are one miss, not two
    const named = new Set<string>();
    for (const g of req.groups) {
      if (dropped.has(requirementDropKey(s.andrewId, g.courses))) continue;
      if (g.courses.some((c) => have.has(pairOf(s.andrewId, c)))) continue;
      const label = g.courses.filter((c) => !exempt.has(c)).join(" or ");
      if (named.has(label)) continue;
      named.add(label);
      miss(s.andrewId, label);
    }
  }
  return { count, examples };
}

export const missingRequired = (ds: Dataset, programs: readonly string[], a: readonly Assignment[], u: readonly Unplaced[]): number =>
  missingRequiredDetail(ds, programs, a, u).count;

export function missingRequiredMessage(m: MissingRequired): string {
  const eg = m.examples.length ? ` (e.g. ${m.examples.join(", ")})` : "";
  return `${m.count} required course(s) are neither placed nor listed as unplaced${eg}; re-run before marking it final.`;
}

/** Round 10 (L1): the reason the engine gives a request it never got to before its time limit (engine.STOPPED_REASON).
 *  Listing it as unplaced keeps the missing-course check honest, so that check alone would let such a build be marked
 *  final: the gate counts these rows itself. They go once the build is run again or the rows are placed by hand. */
export const STOPPED_PREFIX = "not placed: the build stopped at the time limit";
export const stoppedRows = (u: readonly Unplaced[]): number => u.filter((r) => typeof r[2] === "string" && r[2].startsWith(STOPPED_PREFIX)).length;

export interface FinalCheck {
  conflicts: number;
  missing: number;
  missingExamples: string[];
  unplaced: number;
  /** Round 10 (L1): unplaced rows the build left at its time limit (stoppedRows). */
  stopped: number;
  /** 2026-11-20 (the build plan 3.6): the students in two courses of one either-or set that applies to them. Mark final
   *  asks a person to confirm them (store.ts patchRun, `confirmSecondAlternative`); never a refusal (finalRefusal does
   *  not read it). */
  secondAlternative: SecondAlternative[];
}

/** The gate the Exports dialog shows and the server enforces, from one function. */
export function finalCheck(ds: Dataset, programs: readonly string[], a: readonly Assignment[], u: readonly Unplaced[], confirmedDrops: readonly string[] = []): FinalCheck {
  const m = missingRequiredDetail(ds, programs, a, u, confirmedDrops);
  return { conflicts: hardConflicts(ds, a).length, missing: m.count, missingExamples: m.examples, unplaced: u.length, stopped: stoppedRows(u), secondAlternative: secondAlternativePairs(ds, a) };
}

/** "" when the version can be marked final; else the refusal, in the server's words. */
export function finalRefusal(check: FinalCheck): string {
  if (check.conflicts) return `This version has ${check.conflicts} time conflict(s); fix them before marking it final.`;
  if (check.missing) return missingRequiredMessage({ count: check.missing, examples: check.missingExamples });
  if (check.stopped) {
    return `This version has ${check.stopped} request(s) the build stopped before placing, at the time limit; build again with fewer programs, or place them, before marking it final.`;
  }
  return "";
}
