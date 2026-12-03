// Ask-box budget guards. Server-only key check lives in workspaces.assistantAskEnabled.
import { retryText } from "./time-text";

export const ASK_RATE_PER_HOUR = 60;
export const ASK_WINDOW_MS = 60 * 60 * 1000;
/** The API model's output cap (server only: the backup on staff computers has its own, ask-backup-text.ts). 600 until
 *  2026-11-14; Groq's gpt-oss counts its reasoning inside it, so 1,000 leaves room for the JSON after the reasoning
 *  (an answer cut off at it is named cut_off and the backup takes the question). To be tuned from the measured output
 *  tokens (scripts/groq-smoke.mjs, and the cut-off warnings ask-model.ts logs). */
export const ASK_MAX_OUTPUT_TOKENS = 1000;
/** The early size check's cap when no key says otherwise (ask-model.ts askInputCaps), and Anthropic's per request. */
export const ASK_MAX_INPUT_TOKENS = 20_000;

/** Rough token estimate: 1 token ≈ 4 characters. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function allowAskHits(
  hits: readonly number[],
  now = Date.now(),
  limit = ASK_RATE_PER_HOUR,
  windowMs = ASK_WINDOW_MS,
): { ok: true; next: number[] } | { ok: false; next: number[]; retryAfterSec: number } {
  const since = now - windowMs;
  const recent = hits.filter((t) => t > since);
  if (recent.length >= limit) {
    // round 9 (review): the wait is until enough hits expire to leave fewer than `limit`, not until the oldest does:
    // a record can hold more than `limit` (staff hits counted against the advisor limit after a role change)
    const freesOne = [...recent].sort((a, b) => a - b)[recent.length - limit];
    return { ok: false, next: recent, retryAfterSec: Math.max(1, Math.ceil((freesOne + windowMs - now) / 1000)) };
  }
  return { ok: true, next: [...recent, now] };
}

export function inputTokenError(system: string, prompt: string, cap = ASK_MAX_INPUT_TOKENS): string | null {
  const n = estimateTokens(system) + estimateTokens(prompt);
  if (n <= cap) return null;
  return `That request is too large for Ask (${n} tokens, cap ${cap}). Narrow the program or ask about fewer students.`;
}

/** Round 9 (QA A6): a question shorter than this (after trimming) is refused before it counts against the hourly
 *  limit, in the browser and on the server, so a stray key press never uses up one of an advisor's questions. */
export const ASK_QUESTION_MIN = 3;

/** Why a question can't be sent yet, or null: empty, under ASK_QUESTION_MIN characters, or over `max`. */
export function askQuestionError(question: string, max: number): string | null {
  const q = question.trim();
  if (!q) return "Type a question first.";
  if (q.length < ASK_QUESTION_MIN) return `Type a question of at least ${ASK_QUESTION_MIN} characters.`;
  if (q.length > max) return `Type a question of at most ${max} characters.`;
  return null;
}

/** Round 9 (QA A6): whether a key press in the question box sends it. Enter alone sends; Shift+Enter is a new line;
 *  Tab never sends (it moves focus); Enter while an input method is composing (isComposing, or keyCode 229 in browsers
 *  that report it that way) only confirms the composition. */
export function sendsOnKey(e: { key: string; shiftKey?: boolean; isComposing?: boolean; keyCode?: number }): boolean {
  if (e.key !== "Enter" || e.shiftKey) return false;
  return !e.isComposing && e.keyCode !== 229;
}

/** Round 9 (QA A12): an advisor over the hourly Ask limit is told when to try again in clock time, not seconds:
 *  "You've used this hour's 10 questions. Try again at 5:40 PM (in about 59 min)." */
export function askLimitText(limit: number, retryAfterSec: number, now: number = Date.now()): string {
  return `You've used this hour's ${limit} questions. ${retryText(retryAfterSec * 1000, now)}.`;
}

/** Round 9 (QA A12): the advisor's other hourly limits (downloads, change requests, direct edits) in the same words:
 *  "<what> are limited to <n> an hour. Try again at 5:40 PM (in about 59 min)." */
export function hourlyLimitText(what: string, limit: number, retryAfterSec: number, now: number = Date.now()): string {
  return `${what} are limited to ${limit} an hour. ${retryText(retryAfterSec * 1000, now)}.`;
}
