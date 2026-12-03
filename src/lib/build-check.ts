// Server only. The check after a build (2026-11-20; the owner, 2026-11-19 late: "the rule-based system does the work,
// then the AI comes in at the end to validate and make minor changes so Erin has minimum modification").
//
// The engine and its rules stay the scheduler. Once a build is saved, Review results asks this step (POST
// /api/terms/{t}/check) to read the head version:
//   1. the engine's op "check" (mode facts) lists what the rules could not settle, with each student's options;
//   2. a compact summary of those facts goes to the hosted model (ask-model.ts callAskModel, the Ask provider code),
//      which proposes at most BUILD_CHECK_MAX small changes in a strict JSON shape. Every Andrew ID in the summary is a
//      per-call token there (ask-privacy.ts, in apiModelCall), and the reply is mapped back before it is read here;
//   3. each proposal passes the gates a hand change passes (the plan's own checks in expandAskIntents, then the save's
//      exemption, either-or, Monday to Thursday clash and seat gates) and the check's own refusals (a locked row, a Z
//      section, a class with no set time when the term answered no);
//   4. the engine's op "check" (mode score) keeps only the ones that make a figure better and none worse.
// A qualifying first-build move can be saved automatically as an audited, undoable version. Other suggestions
// go through the existing Ask plan and Apply. If the check cannot run, the draft stays available. After an automatic
// move the other suggestions are not sent (they were made for version 1; `applied.notKept` counts them): a check of
// the new version makes new ones.
import { z } from "zod";
import { ASK_BACKUP_INPUT_CAP, ASK_NOT_CONFIGURED, askInputCaps, callAskModel, isAskBudgetError } from "./ask-model";
import { askApiErrorOf, classifyAskError } from "./ask-health";
import { isAskPrivacyError } from "./ask-privacy";
import { expandAskIntents, type AskIntent, type AskPlan, type AskPlanRow } from "./ask-plan";
import { consumeAskQuota } from "./assistant-rate";
import { estimateTokens } from "./assistant-limits";
import { offerBuildCheckLocal, readBuildCheckLocalReply, requireLiveBuildCheckLocal, restoreBuildCheckLocal, spendBuildCheckLocal } from "./build-check-local";
import { readEngine } from "./server-engine";
import { autoText, cutReason, fixesText, moveText, placeText, swapText } from "./build-check-text";
import { cutWhole } from "./choices";
import { editableTerm } from "./edits";
import { HttpError, type User } from "./firebaseAdmin";
import { createVersion, getDataset, getRun, getVersion, withSeatsNow } from "./store";
import { roomOf, roomSeatsOf, sectionGroupLoads } from "./over-max";
import { isChoiceGapReason } from "./problem-id";
import { previousYearSectionChanges } from "./section-history";
import { buildMayFill, isZSection } from "./section-kind";
import { tbaAnswerOf } from "./tba-question";
import { modelKey } from "./secrets";
import { saveClashes, saveExempt, saveSeats, saveSecondAlternative } from "./validator";
import type { Assignment, BuildCheckProposal, BuildCheckResult, BuildCheckWhy, CheckAccepted, CheckFacts, CheckFigures, CheckOption, CheckWishWhy, Dataset, SchedulingReviewFailure, Section, Term, Unplaced } from "./types";
import { unmetRequirementCourses } from "./scheduling-flags";
import { listSchedulingClarificationSnapshot, noteSchedulingFailure, recordSchedulingReviewFlags } from "./scheduling-review";
import { localModelAllowed } from "./workspaces";

/** At most this many suggestions per check (the risks: five 140-character reasons fit gpt-oss's output cap). */
export const BUILD_CHECK_MAX = 5;
/** The summary's hard cap, in estimateTokens' measure. */
export const CHECK_SUMMARY_MAX_TOKENS = 3_000;
/** Lines per kind, in priority order: U unplaced, E uneven, R rooms, L long days, F Friday overlaps, W preferred
 *  sections not met (2026-11-20, the build plan 4: a wish, never a rule), Q questions. */
export const CHECK_LINES = { U: 20, E: 8, R: 6, L: 10, F: 10, W: 6, Q: 6 } as const;
type Kind = keyof typeof CHECK_LINES;
const ORDER: Kind[] = ["U", "E", "R", "L", "F", "W", "Q"];
/** Each list the engine sends back: what the summary can show. */
const ENGINE_LIMITS = { unplaced: CHECK_LINES.U, uneven: CHECK_LINES.E, rooms: CHECK_LINES.R, longDays: CHECK_LINES.L, friday: CHECK_LINES.F, wishes: CHECK_LINES.W, questions: CHECK_LINES.Q };
/** Why the build kept a student out of their preferred section, as a W line says it. */
export const WISH_WHY: Record<CheckWishWhy, string> = {
  locked: "the row is locked",
  not_filled: "the build does not fill that section",
  clash: "it meets at the same time Monday to Thursday",
  full: "the section is full",
  even: "kept to keep the sections even",
};
/** The whole check's time limit (review 2026-11-20): two engine calls and the model call share it, so the check
 *  answers "did not run" inside the route's 60 s and the page's 60 s, never a platform timeout. */
export const CHECK_DEADLINE_MS = 50_000;
/** Kept back from the model call for the score call after it. */
const SCORE_RESERVE_MS = 5_000;
/** Less than this left: the engine call is not made. */
const ENGINE_LEAST_MS = 1_000;
type Hooks = { checkDeadlineMs?: number };
/** Tests only (NODE_ENV=test, the same seam as ask-model.ts askTimeoutMs): a shorter deadline. */
const deadlineMs = (): number =>
  (process.env.NODE_ENV === "test" ? (globalThis as { __schedulerTestHooks?: Hooks }).__schedulerTestHooks?.checkDeadlineMs : undefined) ?? CHECK_DEADLINE_MS;
/** The stale refusal: the head is not what the page loaded. */
export const CHECK_STALE_REFUSAL = "The schedule changed since this page loaded. Reload, then check again.";

export const CHECK_SYSTEM =
  "You review a finished first-semester schedule. A rule engine built it; you only suggest small fixes for what it could not settle. Use only students, courses, sections and options in the lines given. Suggest at most 5 changes: move one student to another section of the same course, swap two students between sections of one course, or place an unplaced request in a named section. Choose only an option listed for that student. Both students in a swap must have the reciprocal option. Never suggest a lock, a drop, a new course, a Z section, or going over a max. Each reason is one short line. If nothing small helps, return {\"proposals\":[]}.";

// tokens are S_ and 4 digits, more on a large roster (ask-privacy.ts): up to 7 here, so the pattern never refuses one
const TOKEN = { type: "string", pattern: "^S_\\d{4,7}$" };
const COURSE = { type: "string", pattern: "^\\d{2}-\\d{3}$" };
const SECTION = { type: "string", pattern: "^\\d{2}-\\d{3} [A-Z0-9]{1,4}$" };
const REASON = { type: "string", maxLength: 140 };
export const CHECK_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["proposals"],
  properties: {
    proposals: {
      type: "array",
      maxItems: BUILD_CHECK_MAX,
      items: {
        anyOf: [
          { type: "object", additionalProperties: false, required: ["kind", "student", "course", "to", "reason"], properties: { kind: { const: "move" }, student: TOKEN, course: COURSE, to: SECTION, reason: REASON } },
          { type: "object", additionalProperties: false, required: ["kind", "student", "other", "course", "reason"], properties: { kind: { const: "swap" }, student: TOKEN, other: TOKEN, course: COURSE, reason: REASON } },
          { type: "object", additionalProperties: false, required: ["kind", "student", "course", "to", "reason"], properties: { kind: { const: "place" }, student: TOKEN, course: COURSE, to: SECTION, reason: REASON } },
        ],
      },
    },
  },
};

// ---------- the summary ----------

const option = (o: CheckOption): string => `${o.key} ${o.times} (${o.free === null ? "seat count unknown" : `${o.free} free`})`;
const options = (os: readonly CheckOption[], withFrom = false): string =>
  os.length ? ` Options: ${os.map((o) => (withFrom && o.from ? `${o.from} to ${option(o)}` : option(o))).join("; ")}` : " Options: none";
const letterOf = (key: string): string => key.split(" ").slice(1).join(" ") || key;
const hours = (minutes: number): string => `${Math.round((minutes / 60) * 10) / 10}h`;

/** Every line the facts give, per kind, in order (the caller keeps a prefix of each). Andrew IDs are written as they
 *  are: the privacy layer turns each into its token in the one place a hosted call is made. */
export function checkLines(facts: CheckFacts, students: readonly { andrewId: string; program?: string }[]): Record<Kind, string[]> {
  const program = new Map(students.map((s) => [s.andrewId, s.program ?? ""]));
  return {
    U: facts.unplaced.map((u, i) => `U${i + 1} ${u.andrewId} ${program.get(u.andrewId) ?? ""} needs ${u.course} (${u.reason.slice(0, 80)}).${options(u.options)}`.replace(/\s{2,}/g, " ")),
    E: facts.uneven.map((e, i) => `E${i + 1} ${e.course} gap ${e.gap} (band ${e.band}): ${e.sections.map((x) => `${letterOf(x.key)} ${x.load}/${x.target}`).join(", ")}${e.move ? `. ${e.move.andrewId} can move from ${e.move.from} to ${option(e.move.option)}.` : ""}`),
    R: facts.rooms.map((r, i) => `R${i + 1} ${r.room} ${r.when} ${r.load} in ${r.seats} seats: ${r.sections.join(", ")}`),
    L: facts.longDays.map((l, i) => `L${i + 1} ${l.andrewId} long day ${l.day} mini ${l.mini} (${hours(l.span)}).${options(l.options, true)}`),
    F: facts.friday.map((f, i) => `F${i + 1} ${f.andrewId} ${f.a} and ${f.b} meet on Friday.${options(f.options, true)}`),
    W: (facts.wishes ?? []).map((w, i) => `W${i + 1} ${w.andrewId} prefers ${w.wanted}, is in ${w.has} (${WISH_WHY[w.why] ?? w.why}).${options(w.options)}`),
    Q: facts.questions.map((q, i) =>
      q.kind === "exempt" ? `Q${i + 1} ${q.andrewId} is in ${q.courses[0]} but exempt from it (for staff)` : `Q${i + 1} ${q.andrewId} holds ${q.courses.join(" and ")} (one of a set; for staff)`,
    ),
  };
}

const PROMPT_HEAD =
  "The rule engine finished this schedule. Each line is one thing it could not settle: U an unplaced request, E an uneven course (section load/target), R a room past its seats, L a long day, F a Friday overlap, W a preferred section not met (a wish, never a rule), Q a question for staff (never change a Q line). Options are sections with no known Monday to Thursday clash. A seat count can be unknown.";
// the tail keeps even a one-line prompt's reservation at or above ASK_LEAST_RESERVE_MICRO (ask-model.test.mjs checks it)
const PROMPT_TAIL = `Use each student's token exactly as given, and never name a student who is not in the lines. Answer with JSON only: {"proposals":[...]}, at most ${BUILD_CHECK_MAX}.`;

/** The prompt for these lines (a prefix of each kind). */
function promptOf(lines: Record<Kind, string[]>, counts: Record<Kind, number>): string {
  const body = ORDER.flatMap((k) => lines[k].slice(0, counts[k]));
  return [PROMPT_HEAD, ...body, PROMPT_TAIL].join("\n");
}

/** The prompt that fits `budget` (estimated tokens for system and prompt together) and CHECK_SUMMARY_MAX_TOKENS: the
 *  lowest kind is halved first (Q, then W, F, L, R, E), U last and never below 5 lines. null when even that does not
 *  fit (the check answers too_large). */
export function checkSummary(facts: CheckFacts, students: readonly { andrewId: string; program?: string }[], budget: number): { prompt: string; counts: Record<Kind, number> } | null {
  const lines = checkLines(facts, students);
  const counts = Object.fromEntries(ORDER.map((k) => [k, Math.min(CHECK_LINES[k], lines[k].length)])) as Record<Kind, number>;
  const system = estimateTokens(CHECK_SYSTEM);
  const fits = (p: string) => estimateTokens(p) <= CHECK_SUMMARY_MAX_TOKENS && system + estimateTokens(p) <= budget;
  for (;;) {
    const prompt = promptOf(lines, counts);
    if (fits(prompt)) return { prompt, counts };
    const lower = [...ORDER].reverse().find((k) => k !== "U" && counts[k] > 0);
    if (lower) counts[lower] = Math.floor(counts[lower] / 2);
    else if (counts.U > 5) counts.U = Math.max(5, Math.floor(counts.U / 2));
    else return null;
  }
}

// ---------- the model's answer ----------

const idText = z.string().trim().min(1).max(64);
const courseText = z.string().trim().regex(/^\d{2}-\d{3}$/);
const sectionText = z.string().trim().regex(/^\d{2}-\d{3} [A-Za-z0-9]{1,4}$/);
const reasonText = z.string().max(2_000).transform(cutReason);
const proposalSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("move"), student: idText, course: courseText, to: sectionText, reason: reasonText }),
  z.object({ kind: z.literal("swap"), student: idText, other: idText, course: courseText, reason: reasonText }),
  z.object({ kind: z.literal("place"), student: idText, course: courseText, to: sectionText, reason: reasonText }),
]);
export type CheckProposal = z.infer<typeof proposalSchema>;

/** The model's proposals (its first {...}, read tolerantly): at most BUILD_CHECK_MAX, the items of a bad shape left
 *  out and counted. null when there is no readable object with a `proposals` list. */
export function readCheckProposals(text: string): { proposals: CheckProposal[]; bad: number } | null {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(match[0]);
  } catch {
    return null;
  }
  const list = (raw as { proposals?: unknown } | null)?.proposals;
  if (!Array.isArray(list)) return null;
  const proposals: CheckProposal[] = [];
  let bad = 0;
  for (const item of list.slice(0, BUILD_CHECK_MAX)) {
    const p = proposalSchema.safeParse(item);
    if (p.success) proposals.push(p.data);
    else bad++;
  }
  return { proposals, bad };
}

// ---------- the gates ----------

export interface CheckContext {
  dataset: Dataset;
  assignments: readonly Assignment[];
  unplaced: readonly Unplaced[];
  versionId: string;
  /** the run's answer to the TBA question (run.settings.placeTba); a run saved without one takes the term's answer,
   *  and reads as yes only while the term has none */
  placeTba: boolean;
}

export interface Vetted {
  id: string;
  proposal: CheckProposal;
  intents: AskIntent[];
  /** the changes the engine scores: one per moved or placed student */
  changes: { andrewId: string; course: string; to: string }[];
  /** the section each student leaves (null for a place) */
  from: Record<string, string | null>;
}

/** Requests the check never seats: a choice nobody made, a requirement marked "neither". */

/** The rows after a plan's rows are made on `before` (a move or place sets the row; Ask locks what it places). */
function rowsAfter(before: readonly Assignment[], rows: readonly AskPlanRow[]): Assignment[] {
  const out = before.map((a) => [...a] as Assignment);
  for (const r of rows) {
    const i = out.findIndex((a) => a[0] === r.student && a[1] === r.course);
    if (i >= 0) out[i] = [r.student, r.course, r.to!, true];
    else out.push([r.student, r.course, r.to!, true]);
  }
  return out;
}

/** The plan these intents expand to on the head, when it is exactly `expected` rows of a move or a place, none over a
 *  max and nothing skipped, and the save's own gates pass (no exemption, no second course of a set, no new Monday to
 *  Thursday clash, no section or room pushed past its seats). Else null. */
export function planIfClean(intents: AskIntent[], ctx: CheckContext, expected: number): AskPlan | null {
  const plan = expandAskIntents(intents, ctx.dataset, ctx.assignments, ctx.unplaced, ctx.dataset.students, ctx.versionId);
  if (plan.skipped.length || plan.rows.length !== expected) return null;
  if (plan.rows.some((r) => (r.kind !== "move" && r.kind !== "place") || r.overCapacity || r.red || !r.to)) return null;
  return saveGateRefusal(ctx.dataset, ctx.assignments, rowsAfter(ctx.assignments, plan.rows)) ? null : plan;
}

/** The save's own gates on the rows before and after, as a hand change meets them at save, with no confirm given:
 *  the first that refuses, else null. expandAskIntents already reads clashes and seats on its working copy, so these
 *  stand behind it (review 2026-11-20: tested on their own, so a gate that stops working is seen). */
export function saveGateRefusal(ds: Dataset, before: readonly Assignment[], after: readonly Assignment[]): "exempt" | "second_course" | "clash" | "seats" | null {
  if (saveExempt(ds, before, after).length) return "exempt";
  if (saveSecondAlternative(ds, before, after).length) return "second_course";
  if (saveClashes(ds, before, after).length) return "clash";
  if (saveSeats(sectionGroupLoads(ds.sections, before), sectionGroupLoads(ds.sections, after), ds.sections).reasons.length) return "seats";
  return null;
}

/** Each proposal, in the model's order, through the check's own refusals and then the hand-change gates on the head
 *  alone. Returns the ones that pass, and how many were dropped. */
export function vetProposals(proposals: readonly CheckProposal[], ctx: CheckContext): { kept: Vetted[]; dropped: number } {
  const ds = ctx.dataset;
  const students = new Set(ds.students.map((s) => s.andrewId));
  const byKey = new Map(ds.sections.map((s) => [`${s.course} ${s.section}`, s]));
  const row = (aid: string, course: string) => ctx.assignments.find((a) => a[0] === aid && a[1] === course) ?? null;
  const hasPlaceableRequest = (aid: string, course: string) => {
    const rows = ctx.unplaced.filter((u) => u[0] === aid && u[1] === course);
    return rows.length > 0 && !rows.some((u) => isChoiceGapReason(u[2]));
  };
  /** a section of `course` the build may fill */
  const fillable = (key: string, course: string): boolean => {
    const s = byKey.get(key);
    return !!s && s.course === course && !isZSection(s) && buildMayFill(s, ctx.placeTba);
  };
  const kept: Vetted[] = [];
  let dropped = 0;
  const seen = new Set<string>();
  proposals.forEach((p, i) => {
    const vetted = ((): Vetted | null => {
      if (!students.has(p.student)) return null;
      const id = `c${i + 1}`;
      if (p.kind === "move") {
        const r = row(p.student, p.course);
        if (!r || r[3] || r[2] === p.to || !fillable(p.to, p.course)) return null;
        return { id, proposal: p, intents: [{ kind: "move", andrewId: p.student, course: p.course, to: p.to }], changes: [{ andrewId: p.student, course: p.course, to: p.to }], from: { [p.student]: r[2] } };
      }
      if (p.kind === "place") {
        if (!hasPlaceableRequest(p.student, p.course) || row(p.student, p.course) || !fillable(p.to, p.course)) return null;
        return { id, proposal: p, intents: [{ kind: "place", andrewId: p.student, course: p.course, to: p.to }], changes: [{ andrewId: p.student, course: p.course, to: p.to }], from: { [p.student]: null } };
      }
      if (!students.has(p.other) || p.other === p.student) return null;
      const a = row(p.student, p.course);
      const b = row(p.other, p.course);
      if (!a || !b || a[3] || b[3] || a[2] === b[2] || !fillable(a[2], p.course) || !fillable(b[2], p.course)) return null;
      return {
        id,
        proposal: p,
        intents: [
          { kind: "move", andrewId: p.student, course: p.course, to: b[2] },
          { kind: "move", andrewId: p.other, course: p.course, to: a[2] },
        ],
        changes: [
          { andrewId: p.student, course: p.course, to: b[2] },
          { andrewId: p.other, course: p.course, to: a[2] },
        ],
        from: { [p.student]: a[2], [p.other]: b[2] },
      };
    })();
    // one suggestion per student and course: a second one about the same row is the same idea twice
    const keys = vetted ? vetted.changes.map((c) => `${c.andrewId}|${c.course}`) : [];
    if (!vetted || keys.some((k) => seen.has(k)) || !planIfClean(vetted.intents, ctx, vetted.intents.length)) {
      dropped++;
      return;
    }
    keys.forEach((k) => seen.add(k));
    kept.push(vetted);
  });
  return { kept, dropped };
}

/** Only the student, source row and destination actually offered to the model may be scored. */
export function listedOptions(facts: CheckFacts, counts: Record<Kind, number>) {
  const known = new Map<string, number | null>();
  const key = (student: string, course: string, from: string | null, to: string) => JSON.stringify([student, course, from, to]);
  const add = (student: string, course: string, from: string | null, o: CheckOption) => known.set(key(student, course, from, o.key), o.free);
  for (const row of facts.unplaced.slice(0, counts.U)) for (const o of row.options) add(row.andrewId, row.course, null, o);
  for (const e of facts.uneven.slice(0, counts.E)) if (e.move) add(e.move.andrewId, e.course, e.move.from, e.move.option);
  for (const row of [...facts.longDays.slice(0, counts.L), ...facts.friday.slice(0, counts.F)]) {
    for (const o of row.options) if (o.course && o.from) add(row.andrewId, o.course, o.from, o);
  }
  for (const w of (facts.wishes ?? []).slice(0, counts.W)) for (const o of w.options) add(w.andrewId, w.course, w.has, o);
  const disputed = new Set(facts.questions.flatMap(q => q.courses.map(c => JSON.stringify([q.andrewId, c]))));
  return (v: Vetted, knownSeats = false) => v.changes.every(c => {
    const k = key(c.andrewId, c.course, v.from[c.andrewId], c.to);
    return !disputed.has(JSON.stringify([c.andrewId, c.course])) && known.has(k) && (!knownSeats || (known.get(k) ?? 0) > 0);
  });
}

const times = (s: Section) => JSON.stringify(s.meetings.flatMap(m => [...m.days].map(d => [d, m.start, m.end])).sort());

/** A correction on the first engine version keeps the student's course, its title (two topics can share one course
 *  number: 2026-11-25 review), the time, the units and the unlocked status. */
export function canAutoMove(v: Vetted, ctx: CheckContext, score: CheckAccepted, prefs: boolean): boolean {
  if (v.proposal.kind !== "move" || v.changes.length !== 1) return false;
  const { andrewId, course, to } = v.changes[0];
  const original = ctx.assignments.find(r => r[0] === andrewId && r[1] === course);
  if (!original || original[3] || original[2] !== v.from[andrewId]) return false;
  const src = ctx.dataset.sections.find(s => `${s.course} ${s.section}` === original[2]);
  const dst = ctx.dataset.sections.find(s => `${s.course} ${s.section}` === to);
  if (!src || !dst || src.course !== dst.course || !src.meetings.length || !dst.meetings.length || !buildMayFill(src) || !buildMayFill(dst) ||
      src.title !== dst.title || src.mini !== dst.mini || src.units !== dst.units || times(src) !== times(dst)) return false;
  const roomSeats = roomSeatsOf(ctx.dataset.sections);
  if (!dst.meetings.every(m => (roomSeats.get(roomOf(dst, m)) ?? 0) > 0)) return false;
  if (ctx.dataset.softConstraints?.some(s => s.avoidSections.includes(to))) return false;
  if (prefs && ctx.dataset.preferences?.[andrewId]?.includes(original[2])) return false;
  const keys = Object.keys(figuresSchema.shape) as (keyof CheckFigures)[];
  return keys.every(k => Number.isFinite(score.before[k]) && Number.isFinite(score.after[k]) && score.after[k] <= score.before[k]) &&
    keys.some(k => score.after[k] < score.before[k]);
}

/** The final plan: every accepted suggestion's intents, in order, expanded on the head together. It must give exactly
 *  their rows and pass the gates together; else the last one is dropped and it is tried again (at most 5 times). */
export function finalPlan(accepted: readonly Vetted[], ctx: CheckContext): { plan: AskPlan | null; kept: Vetted[] } {
  let kept = [...accepted];
  for (let tries = 0; kept.length && tries <= 5; tries++) {
    const intents = kept.flatMap((v) => v.intents);
    const plan = planIfClean(intents, ctx, intents.length);
    if (plan) return { plan, kept };
    kept = kept.slice(0, -1);
  }
  return { plan: null, kept: [] };
}

/** The suggestion Erin reads: its sentence, what it fixes, and its plan rows. */
export function proposalOf(v: Vetted, plan: AskPlan, accepted: CheckAccepted | undefined, ds: Dataset): BuildCheckProposal {
  const nameOf = new Map(ds.students.map((s) => [s.andrewId, s.name ?? null]));
  const p = v.proposal;
  const rowIds = plan.rows.filter((r) => v.changes.some((c) => c.andrewId === r.student && c.course === r.course && c.to === r.to)).map((r) => r.id);
  const text =
    p.kind === "move"
      ? moveText(nameOf.get(p.student), p.student, p.course, v.from[p.student] ?? "", p.to)
      : p.kind === "place"
        ? placeText(nameOf.get(p.student), p.student, p.to)
        : swapText(nameOf.get(p.student), p.student, v.from[p.student] ?? "", nameOf.get(p.other), p.other, v.from[p.other] ?? "");
  return { id: v.id, kind: p.kind, text, fixes: accepted ? fixesText(accepted) : "", reason: "", rowIds };
}

/** A model failure in the panel's words. */
export function whyOf(err: unknown): BuildCheckWhy {
  if (isAskBudgetError(err)) return "used_up";
  // review 2026-11-20: a prompt the privacy layer would not send is no answer that could not be read
  if (isAskPrivacyError(err)) return err.why === "unsent" ? "unsent" : "unreadable";
  if ((err as Error | null)?.message === ASK_NOT_CONFIGURED) return "no_key";
  const reason = askApiErrorOf(err)?.reason ?? classifyAskError(err).reason;
  if (reason === "rate_limited") return "busy";
  if (reason === "cut_off") return "unreadable";
  if (reason === "request_too_large") return "too_large";
  if (reason === "no_key") return "no_key";
  if (reason === "budget") return "used_up";
  return "unreachable";
}

const figuresSchema = z.object({
  unplaced: z.number(), clashes: z.number(), uneven: z.number(), roomOver: z.number(),
  maxOver: z.number(), longDays: z.number(), friday: z.number(),
});
const scoreSchema = z.object({
  base: figuresSchema,
  accepted: z.array(z.object({
    id: z.string(), before: figuresSchema, after: figuresSchema, maxSectionSpread: z.number().optional(),
    gaps: z.array(z.object({ course: z.string(), before: z.number(), after: z.number() })), rooms: z.array(z.string()),
  })).max(BUILD_CHECK_MAX),
});

/**
 * POST /api/terms/{t}/check: the check on the head version. `body`: { runId, versionId } as the page loaded them (a
 * head that moved since is a 409). Answers { ran: false, why } when no key is set, the budget or the person's hourly Ask
 * limit is used up, the engine does not answer, the model is busy or can't be reached, or its answer can't be read;
 * else the suggestions that passed, as one plan. The whole check has one deadline (CHECK_DEADLINE_MS).
 */
export async function runBuildCheck(user: User, term: Term, body: Record<string, unknown>, authorization: string, signal?: AbortSignal | null): Promise<BuildCheckResult> {
  editableTerm(term);
  const localReply = readBuildCheckLocalReply(body);
  const started = Date.now();
  const left = () => deadlineMs() - (Date.now() - started);
  if (!term.headRunId) throw new HttpError(409, `${term.name} has no schedule yet.`);
  const run = await getRun(term.id, term.headRunId);
  const head = { run, version: await getVersion(term.id, run.id, run.headVersionId) };
  if ((typeof body.runId === "string" && body.runId !== head.run.id) || (typeof body.versionId === "string" && body.versionId !== head.version.version.id)) throw new HttpError(409, CHECK_STALE_REFUSAL);
  const assignments = head.version.assignments as Assignment[];
  const unplaced = head.version.unplaced as Unplaced[];
  const versionId = head.version.version.id;
  const unmetCourses = unmetRequirementCourses(unplaced);
  const reviewScope = { workspaceId: term.workspaceId, termId: term.id, runId: head.run.id, versionId };
  const localOk = body.reviewOnly !== true && (body.localModel === true || localReply !== null) && await localModelAllowed();
  if (localReply) {
    if (!localOk || body.runId !== run.id || body.versionId !== versionId) throw new HttpError(409, CHECK_STALE_REFUSAL);
    await spendBuildCheckLocal(user, reviewScope, localReply);
  }
  // null: the year-before comparison failed. That is no "nothing changed", so the check saves no move by itself.
  const sectionChanges = await previousYearSectionChanges(term, run, assignments, unplaced).catch(() => null);
  const sectionCourses = sectionChanges?.courses.map(({ course }) => course) ?? [];
  let recorded = true;
  try {
    await recordSchedulingReviewFlags(reviewScope, unmetCourses, user, sectionCourses);
  } catch (error) {
    if (error instanceof HttpError && error.status < 500) throw error;
    // Keep the staff fact visible and let Check again retry persistence for this same snapshot.
    recorded = false;
  }
  const withReview = async (result: BuildCheckResult): Promise<BuildCheckResult> => {
    if (!unmetCourses.length && !sectionChanges) return result;
    // Load private notes under a live permission check after the potentially slow model and engine calls.
    const answers = recorded
      ? await listSchedulingClarificationSnapshot({ ...reviewScope, user, courses: unmetCourses, sectionCourses }).catch((error: unknown) => {
        if (error instanceof HttpError && error.status < 500) throw error;
        return null;
      })
      : undefined;
    return {
      ...result,
      review: {
        versionId, unmetCourses, recorded,
        ...(sectionChanges ? { sectionChanges } : {}),
        ...(answers?.clarifications.length ? { clarifications: answers.clarifications } : {}),
        ...(answers?.sectionClarifications.length ? { sectionClarifications: answers.sectionClarifications } : {}),
        ...(answers === null ? { clarificationsUnavailable: true } : {}),
      },
    };
  };
  const failed = (why: BuildCheckWhy, failure?: SchedulingReviewFailure, localModel?: Extract<BuildCheckResult, { ran: false }>["localModel"]) => {
    if (failure && !signal?.aborted) noteSchedulingFailure(reviewScope, failure);
    return withReview({ ran: false, why, ...(localModel ? { localModel } : {}) });
  };
  const successful = async (result: Extract<BuildCheckResult, { ran: true }>) => {
    if (localReply) await requireLiveBuildCheckLocal(user, reviewScope);
    return withReview(result);
  };
  if (body.reviewOnly === true) return withReview({ ran: false, why: "review_only" });
  if (localReply?.kind === "failed") return failed("unreadable", "browser_error");
  const hasHostedModel = !localReply && !!(await modelKey());
  if (!localReply) {
    if (!hasHostedModel && !localOk) return withReview({ ran: false, why: "no_key" });
    const quota = await consumeAskQuota(user.email);
    if (!quota.ok) return withReview({ ran: false, why: "ask_limit" });
  }
  let ds: Dataset;
  try {
    ds = await withSeatsNow(term, (await getDataset(term.id, run.datasetId)).dataset);
  } catch {
    return failed("engine", "engine_review_inputs");
  }

  const settings = head.run.settings ?? {};
  // the AI check reads a SAVED run, which carries an explicit placeTba. A run saved before the question takes the
  // term's answer (2026-11-25 review: a term that answered no was read as yes), and only a term that never answered
  // reads as yes, the neutral display default. The build gate in store.ts createRun excludes on a missing answer.
  const runTba = (settings as { placeTba?: boolean }).placeTba;
  const placeTba = typeof runTba === "boolean" ? runTba : tbaAnswerOf(term) !== false;
  const state = { dataset: ds, assignments, unplaced, settings: { ...settings, placeTba } };

  // 1. what the rules could not settle
  let factsOut: { figures: CheckFigures; facts: CheckFacts };
  // (review 2026-11-20: an engine that fails, is slow or answers nothing usable is said as the engine, not the model)
  try {
    factsOut = (await readEngine(authorization, "check", { mode: "facts", ...state, limits: ENGINE_LIMITS }, signal, left())) as unknown as typeof factsOut;
  } catch {
    return failed("engine", "engine_facts");
  }
  const base = figuresSchema.safeParse(factsOut.figures);
  const facts = factsOut.facts;
  if (!facts || !base.success) return failed("engine", "engine_facts");

  const offer = async (why: BuildCheckWhy, failure?: SchedulingReviewFailure) => {
    let localModel: Awaited<ReturnType<typeof offerBuildCheckLocal>> = null;
    if (localOk && !localReply && !signal?.aborted) {
      try {
        const backup = checkSummary(facts, ds.students, ASK_BACKUP_INPUT_CAP);
        if (backup) localModel = await offerBuildCheckLocal(user, reviewScope, CHECK_SYSTEM, backup.prompt, CHECK_SCHEMA, ds.students);
      } catch (err) {
        if (err instanceof HttpError && err.status < 500) throw err;
      }
    }
    return failed(why, failure, localModel ?? undefined);
  };

  // 2. The browser offer and replay use the same independent context window.
  const cap = hasHostedModel ? (await askInputCaps({ schema: CHECK_SCHEMA })).first : ASK_BACKUP_INPUT_CAP;
  let summary: ReturnType<typeof checkSummary>;
  let listed: ReturnType<typeof listedOptions>;
  try {
    summary = checkSummary(facts, ds.students, cap);
    if (summary) listed = listedOptions(facts, summary.counts);
    else if (localReply) throw new HttpError(409, CHECK_STALE_REFUSAL);
    else return offer("too_large");
  } catch (err) {
    if (err instanceof HttpError) throw err;
    return failed("engine", "engine_facts");
  }
  const nothing = ORDER.every((k) => summary.counts[k] === 0);
  if (nothing && !localReply) return successful({ ran: true, plan: null, proposals: [], dropped: 0, before: base.data, after: base.data });

  // 3. the model, through the privacy layer (ask-model.ts apiModelCall)
  let text: string;
  try {
    if (localReply) {
      text = restoreBuildCheckLocal(localReply, CHECK_SYSTEM, summary.prompt, CHECK_SCHEMA, ds.students);
    } else {
      if (!hasHostedModel) return offer("no_key");
      // Within the deadline, with time kept back for the score call.
      const modelSignal = AbortSignal.timeout(Math.max(0, left() - SCORE_RESERVE_MS));
      ({ text } = await callAskModel({ system: CHECK_SYSTEM, prompt: summary.prompt, schema: CHECK_SCHEMA, workspaceId: term.workspaceId, signal: signal ? AbortSignal.any([signal, modelSignal]) : modelSignal, people: { students: ds.students, typed: [] } }));
    }
  } catch (err) {
    if (err instanceof HttpError && localReply) throw err;
    if (localReply) return failed("unreadable", "browser_error");
    const why = whyOf(err);
    const failure = why === "busy" ? "model_busy" : why === "unreachable" ? "model_unreachable" :
      why === "unreadable" ? "model_unreadable" : why === "unsent" ? "model_unsent" : undefined;
    return offer(why, failure);
  }
  const read = readCheckProposals(text);
  if (!read) return localReply ? failed("unreadable", "browser_error") : offer("unreadable", "model_unreadable");

  // 4. the gates, on the head alone
  const ctx: CheckContext = { dataset: ds, assignments, unplaced, versionId: head.version.version.id, placeTba };
  const vetted = vetProposals(read.proposals, ctx);
  const inScope = new Set(ds.students.filter(s => !head.run.programs.length || head.run.programs.includes(s.program)).map(s => s.andrewId));
  const listedMoves = vetted.kept.filter(v => listed(v) && v.changes.every(c => inScope.has(c.andrewId)));
  let dropped = read.bad + vetted.dropped + vetted.kept.length - listedMoves.length;
  if (!listedMoves.length) return successful({ ran: true, plan: null, proposals: [], dropped, before: base.data, after: base.data });

  // 5. the engine's own figures: only what makes one better and none worse
  let scored: z.infer<typeof scoreSchema>;
  if (left() < ENGINE_LEAST_MS) return failed("engine", "engine_score");
  try {
    const raw = await readEngine(authorization, "check", {
      mode: "score", ...state, confirmedRequirementDrops: head.version.version.confirmedRequirementDrops ?? [],
      candidates: listedMoves.map((v) => ({ id: v.id, changes: v.changes })),
    }, signal, left());
    const parsed = scoreSchema.safeParse(raw);
    if (!parsed.success) return failed("engine", "engine_score");
    scored = parsed.data;
  } catch {
    return failed("engine", "engine_score");
  }
  const acceptedById = new Map(scored.accepted.map((a) => [a.id, a]));
  const accepted = listedMoves.filter((v) => acceptedById.has(v.id));
  dropped += listedMoves.length - accepted.length;

  // 6. one plan of everything kept, checked together
  const final = finalPlan(accepted, ctx);
  dropped += accepted.length - final.kept.length;
  if (!final.plan) return successful({ ran: true, plan: null, proposals: [], dropped, before: scored.base, after: scored.base });
  const plan: AskPlan = { ...final.plan, baseVersionNumber: head.version.version.number };
  const proposals = final.kept.map((v) => proposalOf(v, plan, acceptedById.get(v.id), ds));
  // The first accepted move was scored on the untouched draft; every later score can depend on it.
  const first = final.kept[0];
  const score = acceptedById.get(first.id)!;
  // the page's own snapshot, pinned: Check again on an older tab never saves by itself
  const pinned = body.versionId === ctx.versionId && body.runId === head.run.id;
  // every Q line reached the check: a capped list could leave out the exemption question the move is about
  const allQuestions = facts.questions.length >= (facts.totals?.questions ?? 0);
  const one = !localReply && sectionChanges === undefined && allQuestions && body.afterBuild === true && pinned &&
      head.run.kind === "engine" && head.version.version.number === 1 && head.run.createdBy === user.email &&
      listed(first, true) && Number.isFinite(score.maxSectionSpread) && score.maxSectionSpread! <= head.version.version.summary.maxSectionSpread &&
      canAutoMove(first, ctx, score, head.run.settings.usePreferences === true)
    ? planIfClean(first.intents, ctx, first.intents.length)
    : null;
  if (one) {
    // 2026-11-25 (QUESTIONS.md 14, guidance B): saved the way Apply saves it, as an Ask plan of one row, so any editor
    // can undo it from the same buttons (edits.ts undoAskVersion), asked first about a section past its max or a room
    // past its seats. No override confirmations: createVersion expands the plan again on the head and runs every save
    // gate in its transaction. A move keeps the row's lock flag, so the row stays unlocked.
    const request = cutWhole(`Automatic build check: ${proposals[0].fixes}`, 300);
    try {
      const saved = await createVersion(user, term, head.run.id, {
        kind: "batch", baseVersionId: ctx.versionId, reason: `Ask: ${request}`, actions: one.rows.flatMap((r) => r.actions),
      }, { via: "ask", askPlan: { id: one.id, request, intents: one.intents }, checkAskPlan: true, requireHeadRun: true,
        requireLiveEditor: true, auditMeta: { source: "build_review" } });
      // 2026-11-23: the other kept suggestions were made for version 1, so their plan is not sent; `notKept` says how
      // many there were, and the panel's Check again reads the new version and makes new ones (never this plan).
      // The save committed. Return only the existing flag summary, without loading private answers for the old version.
      return { ran: true, plan: null, proposals: [], dropped, before: score.before, after: score.after,
        ...(unmetCourses.length ? { review: { versionId, unmetCourses, recorded } } : {}),
        applied: { versionId: saved.version.id, versionNumber: saved.version.number, parentVersionId: saved.version.parentVersionId,
          text: autoText(proposals[0].text, proposals[0].fixes), notKept: final.kept.length - 1 } };
    } catch (e) {
      if (!(e instanceof HttpError) || ![400, 409].includes(e.status)) throw e;
      // A new limit or a newer head requires fresh staff review.
    }
  }
  const last = acceptedById.get(final.kept[final.kept.length - 1].id);
  return successful({ ran: true, plan, proposals, dropped, before: scored.base, after: last?.after ?? base.data });
}
