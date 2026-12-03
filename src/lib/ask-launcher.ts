// The one rule for the Ask button in the page header (src/components/AskLauncher.tsx; round 9: a fixed header button
// that opens a panel docked on the right, no floating button), kept pure so node:test can pin it.
// Ask answers questions about the term on screen and the other terms on file for every staff role (ask-terms.ts), and
// proposes schedule changes only to someone who may edit, on an open term, with a run that is not final on screen. So
// the button has two modes: "plans" (changes and questions) and "questions" (questions alone: a read-only viewer, a
// final or archived term, a final run, or a page with no run on screen yet). It is absent, not disabled, before any
// term exists, on a deleted term, and while the access check has no answer (round 6 §7: two checks in a row
// unanswered pause the edit controls, and Ask with them). Round 8 (QA A8): with ONE term on file the words never
// mention other terms, since there is nothing to ask about across terms.
import type { TermStatus } from "./types";

export type AskShortcut = "staff_review" | "scheduling_flags" | "withdrawal_preview";

export const WITHDRAWAL_PREVIEW_COMMAND = "preview student withdrawals";

/** Recognize explicit navigation, without changing what factual questions like "needs attention" ask for. */
export function askShortcutOf(request: string): AskShortcut | null {
  const command = request.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.!?]+$/, "").trimEnd();
  if (/^(open staff review|review unmet requirements|open needs attention)$/.test(command)) return "staff_review";
  if (/^(show scheduling flags|open scheduling flags|open scheduling review)$/.test(command)) return "scheduling_flags";
  // A pasted list after the command still belongs in the Results preview.
  if (/^preview (student )?withdrawals(?:$|[ ,:;.!?])/.test(command)) return "withdrawal_preview";
  return null;
}

/** A shortcut response names an action. Its destination and label always come from the app. */
export const ASK_SHORTCUTS = {
  staff_review: { href: "/results#unplaced", label: "Open Needs Attention" },
  scheduling_flags: { href: "/scheduling-review", label: "Open Scheduling review" },
  withdrawal_preview: { href: "/results#withdrawals", label: "Open withdrawal preview" },
} as const satisfies Record<AskShortcut, { href: string; label: string }>;

export interface AskShortcutScope {
  termId: string;
  workspaceId: string;
  runId: string | null;
  versionId: string | null;
}

export function canOpenAskShortcut(
  shortcut: AskShortcutScope & { kind: AskShortcut },
  current: AskShortcutScope & { canReviewDraft: boolean; canOpenRecords: boolean; isBaseline: boolean },
): boolean {
  if (shortcut.termId !== current.termId || shortcut.workspaceId !== current.workspaceId) return false;
  if (shortcut.kind === "scheduling_flags") return current.canOpenRecords;
  if (!current.canReviewDraft || shortcut.runId !== current.runId || shortcut.versionId !== current.versionId) return false;
  return shortcut.kind === "staff_review" || (shortcut.kind === "withdrawal_preview" && !current.isBaseline);
}

export interface AskLauncherState {
  canEdit: boolean;
  /** The current term's status, or null before any term exists. */
  termStatus: TermStatus | null;
  /** The run on screen, or null when the page has none (Upload before the first build, an empty History). */
  runStatus: "draft" | "final" | "test" | null;
  /** Round 6 §7: two access checks in a row got no answer; edit controls pause, and so does Ask. */
  accessUnconfirmed: boolean;
  runId: string | null;
  versionId: string | null;
  /** Round 8: another term (not deleted) is on file, so questions can reach past the term on screen. */
  hasOtherTerms?: boolean;
}

/** "plans": a sentence can become a plan to apply (and questions are answered); "questions": answers alone. */
export type AskLauncherMode = "plans" | "questions";

export function askLauncherMode(s: AskLauncherState): AskLauncherMode | null {
  if (s.termStatus === null || s.termStatus === "deleted" || s.accessUnconfirmed) return null;
  const plans = s.canEdit && s.termStatus === "open" && s.runStatus !== null && s.runStatus !== "final" && !!s.runId && !!s.versionId;
  return plans ? "plans" : "questions";
}

export const askLauncherVisible = (s: AskLauncherState): boolean => askLauncherMode(s) !== null;

/** The panel's eyebrow, by mode, when other terms are on file. */
export const ASK_EYEBROW: Record<AskLauncherMode, string> = {
  plans: "Describe a change in plain words, or ask about any term",
  questions: "Ask a question about this term or an earlier one",
};
/** The same with one term on file: no other term to ask about. */
export const ASK_EYEBROW_ONE_TERM: Record<AskLauncherMode, string> = {
  plans: "Describe a change in plain words, or ask about this term",
  questions: "Ask a question about this term",
};
export const askEyebrow = (mode: AskLauncherMode, hasOtherTerms: boolean): string => (hasOtherTerms ? ASK_EYEBROW : ASK_EYEBROW_ONE_TERM)[mode];

/** The header button's title (its tooltip), by mode and whether other terms are on file. */
export function askTitle(mode: AskLauncherMode, hasOtherTerms: boolean): string {
  if (mode === "plans") return hasOtherTerms ? "Ask: describe a change in plain words, or ask about any term" : "Ask: describe a change in plain words, or ask about this term";
  return hasOtherTerms ? "Ask: a question about this term or an earlier one" : "Ask: a question about this term";
}

// Round 9 (QA U9): the long paragraph of examples above the chat became 3 or 4 example chips; a click fills the box.
const PLAN_CHIPS = ["move every MISM student in 95-703 A to B", "fix all the time conflicts in BIDA", "who is still unplaced in BIDA?"];
const QUESTION_CHIPS = ["who is still unplaced in BIDA?", "sections 95-703", "summary"];
const CROSS_TERM_CHIP = "who was in 95-703 A last fall";

/** The example chips under the empty chat, by mode (3 or 4); a cross-term one only when there is another term. */
export function askExampleChips(mode: AskLauncherMode, hasOtherTerms: boolean): string[] {
  const base = mode === "plans" ? PLAN_CHIPS : QUESTION_CHIPS;
  return hasOtherTerms ? [...base, CROSS_TERM_CHIP] : [...base, mode === "plans" ? "drop 93-861 for every MEIM student" : "who is in 95-703 A"];
}

/** The one short line above the chips, by mode. */
export function askIntro(mode: AskLauncherMode, hasOtherTerms: boolean): string {
  if (mode === "plans") return hasOtherTerms ? "Describe a change in plain words, or ask about this term or an earlier one on file." : "Describe a change in plain words, or ask about this term.";
  return hasOtherTerms ? "Ask about this term or an earlier one on file." : "Ask about this term.";
}

/** The closing line under the chips (QA U9: "Changes are made by an editor on an open term." was unclear). */
export const ASK_OUTRO: Record<AskLauncherMode, string> = {
  plans: "Nothing changes until you press Apply.",
  questions: "Editors can make changes while the term is open.",
};

/** The composer's placeholder before any plan, by mode: an instruction, never an example that looks typed in (QA U9). */
export const askPlaceholder = (mode: AskLauncherMode, hasOtherTerms: boolean): string =>
  mode === "plans" ? "Type a change or a question…" : hasOtherTerms ? "Type a question about this term or an earlier one…" : "Type a question about this term…";

/** The run the Ask panel's chip names (round 9, QA D3): the run on screen once its data is loaded; before that the
 *  run the app already knows (the app's current run, or the term's head run); "loading" while its data is on the way;
 *  "unknown" when a run is on screen but nothing about it can be read (the chip then claims nothing); "none" only when
 *  the term truly has no run (no run on screen and no head run). */
export type AskRunChip =
  | { kind: "run"; runNumber: number; versionNumber: number | null }
  | { kind: "loading" }
  | { kind: "unknown" }
  | { kind: "none" };

export function askRunChip(o: {
  /** The run on screen (the app's session), or null. */
  runId: string | null;
  /** The term's head run id, or null when the term has none. */
  headRunId: string | null;
  /** The loaded run data on screen (useRunData), when it has arrived. */
  loaded: { runNumber: number; versionNumber: number } | null;
  /** Runs the app already knows without a fetch: the app's currentRun and the term's head run (either may be null). */
  known: readonly ({ id: string; number: number } | null | undefined)[];
  /** The run data is being fetched right now. */
  loading: boolean;
}): AskRunChip {
  if (o.loaded) return { kind: "run", runNumber: o.loaded.runNumber, versionNumber: o.loaded.versionNumber };
  const target = o.runId ?? o.headRunId;
  if (!target) return { kind: "none" };
  const run = o.known.find((r) => r && r.id === target);
  if (run) return { kind: "run", runNumber: run.number, versionNumber: null };
  return o.loading ? { kind: "loading" } : { kind: "unknown" };
}

/**
 * The panel's one-line context under the term chip: "Run #6 · version 7 · Fall 2027" with a run on screen ("Run #6 ·
 * Fall 2027" before its version is known); "Fall 2027 · Loading…" while it loads; without any run, "Fall 2026 · no run
 * yet" on an open term and "Spring 2026 · no schedule stored" on a closed one; the term name alone when a run is on
 * screen but can't be read (round 9, QA D3: never "no run yet" for a term that has one).
 */
export function askContextLine(termName: string, termStatus: TermStatus, chip: AskRunChip): string {
  if (chip.kind === "run") return chip.versionNumber !== null ? `Run #${chip.runNumber} · version ${chip.versionNumber} · ${termName}` : `Run #${chip.runNumber} · ${termName}`;
  if (chip.kind === "loading") return `${termName} · Loading…`;
  if (chip.kind === "unknown") return termName;
  return termStatus === "open" ? `${termName} · no run yet` : `${termName} · no schedule stored`;
}
