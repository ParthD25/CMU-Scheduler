// 2026-11-20 (the owner, either-or defaults and exemptions, confirmed; "how the saved exempt answer is decided"): the
// saved answer for one MULTI-COURSE either-or cell of one program (such as MSISPM's "Statistics (90-707; 90-711;
// 90-777)"). Does a student marked exempt in that cell take NONE of the courses (EXEMPT_WHOLE, "All of them", the
// pre-2026-11-20 rule), or only skip the named course and move to one of the others (EXEMPT_FIRST_ONLY, "Just the named
// course")? The answer is tied to the program AND the cell's exact course list (final-check.ts exemptRuleKey,
// "MSISPM|90-707;90-711;90-777"): a program with two such cells has two answers, and a cell the Curriculum map changes
// (a course added or removed) can prompt a new answer. A reorder carries one consistent answer forward. A saved key for a cell no longer in the map stays stored
// and never applies to another cell. The engine reads it per cell (Dataset.exemptRules; final-check.ts groupState /
// models.Dataset.exempt_rule_for). This file is the UI-and-storage side:
//   * facts first (multiCourseCells): for each program and multi-course cell, which students are exempt from which
//     course of it (final-check.ts exemptNamed: only students whose answer matters);
//   * the answer is personal to the current term (Term.exemptRules), reused on later builds, shown and
//     changeable on the Build page under 2. Policies, one control per (program, cell);
//   * it is applied to the dataset a build uses (withExemptRules, build-choices.ts datasetForBuild);
//   * a build asks ONCE per (program, cell) that has an exempt student and no saved answer for that exact key
//     (exemptRulesForBuild, the dialog ExemptRuleDialog). Back builds nothing; a build that cannot ask uses the
//     whole-requirement fallback (nothing is saved, so the next build asks).
// SINGLE-course requirements (AIM DFP 95-888, stats 95-796, MS-DA/HCA stats 90-777) are not groups, so this never
// touches them: exempt = no course, unchanged, never asked. Pure (no React, no Firebase): safe for node --test, the
// browser and the server. The dialog is components/ExemptRuleDialog.tsx.
import { EXEMPT_FIRST_ONLY, EXEMPT_WHOLE, exemptNamed, exemptRuleKey, groupsFor, parseExemptRuleKey } from "./final-check";
import type { ApprovedExemptionRules, Dataset, ExemptionRule, Term } from "./types";

export { EXEMPT_FIRST_ONLY, EXEMPT_WHOLE, exemptRuleKey, parseExemptRuleKey } from "./final-check";

/** The dataset a build asks about: the groups, who is exempt, and the programs (the student's own program decides
 *  which of the program's cells applies). */
export type ExemptRuleDataset = Pick<Dataset, "programs" | "students" | "exemptions"> &
  Partial<Pick<Dataset, "placements" | "placementGroups" | "exemptRules">>;

/** One course the program's students are marked exempt from in a cell, and how many of them. */
export interface ExemptRuleNamed {
  course: string;
  count: number;
}

/** One program's multi-course either-or cell, with the facts read from the files: its key, its courses in cell order
 *  (the first is the course a student with no exemption takes by default), and the courses the program's students are
 *  marked exempt from, in cell order, counted (only students whose answer matters; empty when there are none). */
export interface ExemptRuleCell {
  key: string;
  program: string;
  courses: string[];
  named: ExemptRuleNamed[];
  /** review (2026-11-20): the answer saved for an earlier course list of this cell, when the Curriculum map has changed
   *  it (earlierExemptAnswer). Never applied; named only so the question says why it is asked again. */
  earlier?: EarlierExemptAnswer;
  conflicting?: true;
}

/** An answer saved under an older course list of a cell. */
export interface EarlierExemptAnswer {
  courses: string[];
  rule: string;
}

/** What the dialog is told: the cells that need an answer, and the term (so the dialog's hook can remember an answer
 *  for the page's life, as the TBA dialog does). */
export interface ExemptRuleQuestion {
  cells: ExemptRuleCell[];
  termId?: string;
  /** the term's "Use students' preferred courses" setting (review, 2026-11-20): the words promise a preference only
   *  when it is on */
  usePreferences?: boolean;
}

export const isExemptRule = (v: unknown): v is ExemptionRule => v === EXEMPT_WHOLE || v === EXEMPT_FIRST_ONLY;
export const EXEMPT_RULE_CONFLICT = "This requirement has conflicting saved exemption answers. Choose which answer to use.";

/** Exemption scope is a program and set of courses. The current cell order still decides the course default. */
export function exemptionIdentity(key: string): string | null {
  const cell = parseExemptRuleKey(key);
  return cell ? exemptRuleKey(cell.program, [...cell.courses].sort()) : null;
}

function answersByIdentity<T>(answers: Record<string, T>) {
  const groups = new Map<string, [string, T][]>();
  for (const key of Object.keys(answers).sort()) {
    const identity = exemptionIdentity(key);
    if (!identity) continue;
    const versions = groups.get(identity) ?? [];
    versions.push([key, answers[key]]);
    groups.set(identity, versions);
  }
  return groups;
}

/** A new answer (or clear) replaces older orderings of the same cell for this account. */
export function replaceExemptionAliases(
  saved: Record<string, string>, answers: Record<string, string | null>,
): Record<string, string | null> {
  const previous = answersByIdentity(saved);
  const changes: Record<string, string | null> = { ...answers };
  for (const key of Object.keys(answers)) {
    for (const [oldKey] of previous.get(exemptionIdentity(key) ?? "") ?? []) {
      if (oldKey !== key) changes[oldKey] = null;
    }
  }
  return changes;
}

/** Saved answers cleaned: only well-formed per-cell keys (parseExemptRuleKey) with one of the two known words. */
export function cleanExemptRules(rules: Record<string, unknown> | undefined | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(rules ?? {})) if (parseExemptRuleKey(key) && isExemptRule(value)) out[key] = value;
  return out;
}

/** The same answers once cleaned (key by key; the order a map was written in does not matter). store.ts createRun
 *  refuses a build whose dataset carries other answers than the term has saved at the commit (EXEMPT_RULES_CHANGED). */
export function sameExemptRules(a: Record<string, unknown> | undefined | null, b: Record<string, unknown> | undefined | null): boolean {
  const x = cleanExemptRules(a);
  const y = cleanExemptRules(b);
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => x[k] === y[k]);
}

export const EXEMPT_RULES_CHANGED = "The answers about students exempt in an either-or requirement changed while this was building. Build again.";

/** A change between the question and preparing the engine input must not silently replace that answer. */
export function assertBuildExemptRules(answers: Record<string, string>, dataset: Pick<Dataset, "exemptRules">): void {
  if (!sameExemptRules(answers, dataset.exemptRules)) throw new Error(EXEMPT_RULES_CHANGED);
}

/** The saved answers on the term, cleaned (cleanExemptRules). */
export const exemptRulesOf = (term: Pick<Term, "exemptRules"> | null | undefined): Record<string, string> =>
  cleanExemptRules(term?.exemptRules);

export function approvedExemptionRulesOf(value: unknown): ApprovedExemptionRules {
  const rules: ApprovedExemptionRules = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return rules;
  for (const [key, entry] of Object.entries(value)) {
    if (parseExemptRuleKey(key) && isExemptRule(entry?.rule) &&
        typeof entry.proposalId === "string" && /^[a-f0-9]{64}$/.test(entry.proposalId)) {
      rules[key] = { rule: entry.rule, proposalId: entry.proposalId };
    }
  }
  return rules;
}

/** Match the exact cell from the build inputs and keep the approval revision with the dataset. */
export function exemptionRulesForDataset(
  dataset: ExemptRuleDataset,
  termRules: Term["exemptRules"],
  approved: ApprovedExemptionRules | undefined,
): { rules: Record<string, string>; pins: Record<string, string>; conflicts: Set<string> } {
  const rules = cleanExemptRules(termRules);
  const pins: Record<string, string> = {};
  const conflicts = new Set<string>();
  const personal = answersByIdentity(rules);
  const defaults = answersByIdentity(approved ?? {});
  if (!personal.size && !defaults.size) return { rules, pins, conflicts };
  for (const { name } of dataset.programs) {
    for (const group of groupsFor(dataset, name)) {
      const key = exemptRuleKey(name, group.courses);
      const identity = exemptionIdentity(key);
      if (!identity) continue;
      const answers = personal.get(identity) ?? [];
      if (answers.length) {
        for (const [oldKey] of answers) delete rules[oldKey];
        const rule = answers[0][1];
        if (answers.every(([, value]) => value === rule)) rules[key] = rule;
        else conflicts.add(key);
        continue;
      }
      const approvals = defaults.get(identity) ?? [];
      const approval = (approvals.find(([oldKey]) => oldKey === key) ?? approvals[0])?.[1];
      if (!approval) continue;
      if (approvals.some(([, value]) => value.rule !== approval.rule)) {
        conflicts.add(key);
        continue;
      }
      rules[key] = approval.rule;
      pins[key] = approval.proposalId;
    }
  }
  return { rules, pins, conflicts };
}

/** The saved answer for one program's cell, by its exact course list; undefined when none is saved for that key. */
export function savedExemptRule(saved: Record<string, string>, program: string, courses: readonly string[]): string | undefined {
  const answers = answersByIdentity(cleanExemptRules(saved)).get(exemptionIdentity(exemptRuleKey(program, courses)) ?? "") ?? [];
  return answers.length && answers.every(([, value]) => value === answers[0][1]) ? answers[0][1] : undefined;
}

/** The dataset with the saved answers written on (Dataset.exemptRules, which the engine reads). The SAME object when
 *  there are none to apply. build-choices.ts datasetForBuild applies it before the preferences and the picks, so
 *  groupState sees "remaining" when a preference is written. */
export function withExemptRules<T extends Dataset>(ds: T, rules: Record<string, string> | undefined | null): T {
  const clean = cleanExemptRules(rules);
  if (!Object.keys(clean).length) return ds;
  return { ...ds, exemptRules: clean };
}

/** Facts first: every multi-course either-or cell of every program in scope ([] = every program), in program then cell
 *  order, with the courses its students are marked exempt from (exemptNamed) counted. The Build page's Policies list
 *  reads this (every cell, so an answer is settable before a build); the dialog reads cellsNeedingExemptRule. */
export function multiCourseCells(ds: ExemptRuleDataset, programs: readonly string[] = []): ExemptRuleCell[] {
  const scope = new Set(programs);
  const byProgram = new Map<string, string[]>();
  for (const st of ds.students) {
    if (!byProgram.has(st.program)) byProgram.set(st.program, []);
    byProgram.get(st.program)!.push(st.andrewId);
  }
  const out: ExemptRuleCell[] = [];
  for (const prog of ds.programs) {
    if (scope.size && !scope.has(prog.name)) continue;
    for (const g of groupsFor(ds, prog.name)) {
      if (g.courses.length < 2) continue;
      const counts = new Map<string, number>();
      for (const aid of byProgram.get(prog.name) ?? []) {
        for (const c of exemptNamed(ds, aid, g)) counts.set(c, (counts.get(c) ?? 0) + 1);
      }
      out.push({
        key: exemptRuleKey(prog.name, g.courses),
        program: prog.name,
        courses: [...g.courses],
        named: g.courses.filter((c) => counts.has(c)).map((c) => ({ course: c, count: counts.get(c)! })),
      });
    }
  }
  return out;
}

/** An overlapping older answer explains a question about changed membership. Conflicts get a separate message. */
export function earlierExemptAnswer(
  saved: Record<string, string>,
  cell: Pick<ExemptRuleCell, "key" | "program" | "courses">,
  current: readonly Pick<ExemptRuleCell, "key">[],
): EarlierExemptAnswer | null {
  const clean = cleanExemptRules(saved);
  if (savedExemptRule(clean, cell.program, cell.courses)) return null;
  const now = new Set(current.map((c) => exemptionIdentity(c.key)));
  for (const key of Object.keys(clean).sort()) {
    if (now.has(exemptionIdentity(key))) continue;
    const old = parseExemptRuleKey(key);
    if (old?.program === cell.program && old.courses.some((c) => cell.courses.includes(c))) {
      return { courses: old.courses, rule: clean[key] };
    }
  }
  return null;
}

/** The cells a build still needs an answer for: in scope, at least one student marked exempt from a course of the
 *  cell whose answer matters, and no saved answer for that EXACT key (a cell the map changed asks again). Twin:
 *  models.Dataset.exempt_rule_questions (with the dataset's own rules as `saved`). */
export function cellsNeedingExemptRule(
  ds: ExemptRuleDataset,
  programs: readonly string[],
  saved: Record<string, string> = {},
): ExemptRuleCell[] {
  return multiCourseCells(ds, programs).filter((c) => c.named.length > 0 && !isExemptRule(saved[c.key]));
}

/** The answers a build runs with. Nothing to ask: the saved answers. A build that cannot show the dialog (no `ask`):
 *  the saved answers too, so an unanswered cell falls back to the whole requirement and the next build with a dialog
 *  asks. Otherwise the question is asked once: Back (null) gives "back" and saves nothing; an answer is saved to the
 *  term first (`save`, by key), then merged over the saved ones and returned. */
export async function exemptRulesForBuild(args: {
  term: Pick<Term, "exemptRules"> & Partial<Pick<Term, "id" | "settingsDefaults" | "approvedExemptionRules">>;
  dataset: ExemptRuleDataset;
  programs: readonly string[];
  ask?: (q: ExemptRuleQuestion) => Promise<Record<string, string> | null>;
  save: (answers: Record<string, string>) => Promise<void>;
}): Promise<Record<string, string> | "back"> {
  const { rules: saved, conflicts } = exemptionRulesForDataset(args.dataset, args.term.exemptRules, args.term.approvedExemptionRules);
  const pending = cellsNeedingExemptRule(args.dataset, args.programs, saved);
  if (!pending.length) return saved; // every cell with an exempt student is answered (or there is none)
  if (!args.ask && pending.some((cell) => conflicts.has(cell.key))) throw new Error(EXEMPT_RULE_CONFLICT);
  if (!args.ask) return saved; // a build that cannot ask uses the whole-requirement fallback; nothing is saved
  const usePreferences = args.term.settingsDefaults?.usePreferences === true;
  // a cell the Curriculum map changed names the answer saved for its old course list (review: why it is asked again),
  // and a cell the dataset lists twice the answer saved for the listing the build leaves out (round 6)
  const current = multiCourseCells(args.dataset);
  const cells = pending.map((c) => {
    if (conflicts.has(c.key)) return { ...c, conflicting: true as const };
    const earlier = earlierExemptAnswer(exemptRulesOf(args.term), c, current);
    return earlier ? { ...c, earlier } : c;
  });
  const answers = await args.ask({ cells, ...(args.term.id ? { termId: args.term.id } : {}), usePreferences });
  if (answers === null) return "back";
  const clean: Record<string, string> = {};
  for (const c of pending) if (isExemptRule(answers[c.key])) clean[c.key] = answers[c.key];
  if (pending.some((cell) => conflicts.has(cell.key) && !clean[cell.key])) throw new Error(EXEMPT_RULE_CONFLICT);
  await args.save(clean);
  return { ...saved, ...clean };
}

// ---------- words the dialog, the Build page and Upload show ----------

/** "90-707; 90-711; 90-777" (cell order; the first is the default). */
export const cellCourses = (courses: readonly string[]): string => courses.join("; ");

/** "Statistics (90-707; 90-711; 90-777)" when the cell's title is known, else "the requirement (90-707; 90-711;
 *  90-777)". The dataset does not keep the map's cell titles, so today every caller lists the courses. */
export const cellName = (courses: readonly string[], title = ""): string =>
  `${title.trim() || "the requirement"} (${cellCourses(courses)})`;

/** "both", "all three", "all four", ... for a cell of n courses. */
export function allOf(n: number): string {
  const words = ["", "", "both", "all three", "all four", "all five", "all six"];
  return words[n] ?? `all ${n}`;
}

/** "90-707", "90-707 or 90-777", "90-707, 90-711 or 90-777". */
export function orList(courses: readonly string[]): string {
  if (courses.length <= 1) return courses[0] ?? "";
  return `${courses.slice(0, -1).join(", ")} or ${courses[courses.length - 1]}`;
}

/** The question for one cell, naming the real courses and the course(s) the exemptions name:
 *  "MSISPM students marked exempt from 90-707 in the requirement (90-707; 90-711; 90-777): exempt from all three, or
 *  just 90-707?" Students of one cell exempt from different courses: each course is named. */
export function exemptRuleQuestionLine(cell: Pick<ExemptRuleCell, "program" | "courses" | "named">, title = ""): string {
  const named = cell.named.map((n) => n.course);
  const where = cellName(cell.courses, title);
  const all = allOf(cell.courses.length);
  if (named.length <= 1) {
    const c = named[0] ?? cell.courses[0] ?? "";
    return `${cell.program} students marked exempt from ${c} in ${where}: exempt from ${all}, or just ${c}?`;
  }
  return `${cell.program} students marked exempt from ${orList(named)} in ${where}: exempt from ${all}, or just the course each is marked exempt from?`;
}

/** "4 students exempt from 90-707. 1 student exempt from 90-777." ("" when none). */
export const exemptCountsLine = (named: readonly ExemptRuleNamed[]): string =>
  named.map((n) => `${n.count} student${n.count === 1 ? "" : "s"} exempt from ${n.course}.`).join(" ");

/** The courses a "Just the named course" answer moves a student to: the others in the cell (one named course), or
 *  null when the students are exempt from different courses (each moves to a course they are not exempt from). */
export function movedTo(cell: Pick<ExemptRuleCell, "courses" | "named">): string[] | null {
  if (cell.named.length !== 1) return null;
  return cell.courses.filter((c) => c !== cell.named[0].course);
}

export const EXEMPT_RULE_TITLE = "Students exempt in an either-or requirement";
export const EXEMPT_RULE_INTRO =
  "Some requirements list several courses. A student with no exemption takes the first one. For each requirement below, students are marked exempt from one of its courses: are they exempt from all of them, or just the course named?";
/** The two answers, as the dialog and the Build page show them. */
export const EXEMPT_RULE_WHOLE = "All of them";
export const EXEMPT_RULE_FIRST_ONLY = "Just the named course";
export const exemptRuleWholeLine = (): string => "No course from this requirement.";

/** How the build spreads students moved off the named course (review, 2026-11-20): evenly, and a student's preferred
 *  course first only while the term's "Use students' preferred courses" setting is on (preferences.ts applyPreferences
 *  does nothing while it is off). */
export const exemptSpreadWords = (usePreferences = false): string =>
  usePreferences ? "The build uses a student's preferred course first, then spreads the rest evenly." : "The build spreads them evenly.";

/** Where "Just the named course" moves a student: "Moved to 90-709." when one course is left (no spread to speak of),
 *  else "Moved to one of the others (90-711 or 90-777)." and how they are spread (exemptSpreadWords). `to` null: the
 *  students are exempt from different courses, so each moves to a course they are not exempt from. */
export function exemptMoveWords(to: readonly string[] | null, usePreferences = false): string {
  if (to && to.length === 1) return `Moved to ${to[0]}.`;
  const where = to?.length ? `one of the others (${orList(to)})` : "one of the other courses they are not exempt from";
  return `Moved to ${where}. ${exemptSpreadWords(usePreferences)}`;
}

export const exemptRuleFirstOnlyLine = (cell: Pick<ExemptRuleCell, "courses" | "named">, usePreferences = false): string =>
  exemptMoveWords(movedTo(cell), usePreferences);
export const EXEMPT_RULE_BACK = "Back";
export const EXEMPT_RULE_BUILD = "Save and build";
export const EXEMPT_RULE_KEPT =
  "Your answer stays with this term if the same courses are reordered. Adding or removing a course can prompt a new question. Change your answer on the Build page under Policies.";

/** The short label for one answer, for the Build page and History. */
export const exemptRuleLabel = (rule: string): string => (rule === EXEMPT_FIRST_ONLY ? EXEMPT_RULE_FIRST_ONLY : EXEMPT_RULE_WHOLE);

/** Explain a new question when a course was added or removed. */
export const earlierExemptLine = (earlier: EarlierExemptAnswer, courses: readonly string[]): string =>
  `You answered "${exemptRuleLabel(earlier.rule)}" for (${cellCourses(earlier.courses)}). The Curriculum map now lists (${cellCourses(courses)}), so that answer no longer applies.`;

/** The Build page's Policies heading. */
export const EXEMPT_RULE_POLICY_LABEL = "Students exempt in an either-or requirement";

/** The Policies legend for one cell: "MSISPM · the requirement (90-707; 90-711; 90-777)". */
export const exemptRulePolicyLegend = (cell: Pick<ExemptRuleCell, "program" | "courses">): string =>
  `${cell.program} · ${cellName(cell.courses)}`;

/** The Policies words for one cell's current answer (the saved one, or "not answered yet") and its facts. */
export function exemptRulePolicyWords(
  rule: string | undefined,
  cell: Pick<ExemptRuleCell, "courses" | "named" | "earlier" | "conflicting">,
  frozen = false,
  usePreferences = false,
): string[] {
  const lines: string[] = [];
  if (cell.conflicting) {
    lines.push(EXEMPT_RULE_CONFLICT);
  } else if (!isExemptRule(rule)) {
    lines.push(
      cell.named.length
        ? "Not answered yet. Until you answer, a student marked exempt here takes none of the courses. The next build asks."
        : "Not answered yet. No student is marked exempt here in the current files, so nothing is asked.",
    );
    if (cell.earlier) lines.push(earlierExemptLine(cell.earlier, cell.courses));
  } else if (rule === EXEMPT_FIRST_ONLY) {
    lines.push(`${EXEMPT_RULE_FIRST_ONLY}: a student marked exempt here takes another course of it. ${exemptRuleFirstOnlyLine(cell, usePreferences)}`);
  } else {
    lines.push(`${EXEMPT_RULE_WHOLE}: a student marked exempt here takes none of the courses.`);
  }
  const counts = exemptCountsLine(cell.named);
  if (counts) lines.push(counts);
  if (frozen) lines.push("This term is closed: the answer is not saved.");
  return lines;
}
