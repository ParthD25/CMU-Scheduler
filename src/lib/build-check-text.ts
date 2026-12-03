// The words of the check after a build (2026-11-20), on Review results. Pure and client-safe: the server builds each
// suggestion's sentence with these (build-check.ts), the panel (CheckPanel.tsx) shows them, node:test checks them.
// Plain words, short sentences, no em dashes. A suggestion names the student by name and Andrew ID: these go to the
// staff member who asked, never to a model (the model only ever saw tokens, ask-privacy.ts).
import { ASK_RATE_PER_HOUR } from "./assistant-limits";
import type { BuildCheckWhy, CheckAccepted, CheckFigures } from "./types";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The panel's title once the check ran and found something. */
export const checkTitle = (n: number): string => `The check suggests ${plural(n, "small change")}`;
export const CHECK_BODY = "Each one passed the same checks as a change you make by hand. They are applied together, and nothing changes until you press Apply.";
export const CHECK_RUNNING = "The check is reading the schedule.";
export const CHECK_NONE = "The check found nothing small to fix.";
/** Tiny and muted, only when the check dropped something. */
export const checkDropped = (d: number): string => `The check dropped ${plural(d, "idea")} that did not pass the rules.`;

/** "Ada Lovelace (x00000001)", or the Andrew ID alone when the term holds no name. */
export const who = (name: string | null | undefined, id: string): string => (name && name.trim() ? `${name.trim()} (${id})` : id);
export const moveText = (name: string | null | undefined, id: string, course: string, from: string, to: string): string =>
  `Move ${who(name, id)} in ${course} from ${from} to ${to}.`;
export const swapText = (nameA: string | null | undefined, idA: string, fromA: string, nameB: string | null | undefined, idB: string, fromB: string): string =>
  `Swap ${who(nameA, idA)} in ${fromA} and ${who(nameB, idB)} in ${fromB}.`;
export const placeText = (name: string | null | undefined, id: string, to: string): string => `Place ${who(name, id)} in ${to}.`;

/** What one kept suggestion fixes, from the figures around it: only the figures that changed, joined with "; ". */
export function fixesText(a: Pick<CheckAccepted, "before" | "after"> & Partial<Pick<CheckAccepted, "gaps" | "rooms">>): string {
  const { before: b, after: x } = a;
  const down = (k: keyof CheckFigures) => x[k] < b[k] - 1e-9;
  const out: string[] = [];
  if (down("unplaced")) out.push("one fewer unplaced request");
  if (down("clashes")) out.push("one fewer time clash");
  if (down("uneven")) {
    const gaps = (a.gaps ?? []).filter((g) => g.after < g.before);
    if (gaps.length) for (const g of gaps) out.push(`${g.course} is more even (gap ${round1(g.before)} to ${round1(g.after)})`);
    else out.push("a course is more even");
  }
  if (down("roomOver")) {
    const rooms = [...new Set((a.rooms ?? []).map((r) => r.split(" · ")[0]))];
    if (rooms.length) for (const r of rooms) out.push(`${r} is back within its seats`);
    else out.push("fewer students past a room's seats");
  }
  if (down("maxOver")) out.push("fewer students past a section's max");
  if (down("longDays")) out.push("a shorter day");
  if (down("friday")) out.push("one fewer Friday overlap");
  return out.join("; ");
}
const round1 = (n: number): string => String(Math.round(n * 10) / 10);

/** The model's own reason, as plain text, at most 140 characters. */
export const REASON_MAX = 140;
export const cutReason = (reason: string): string =>
  [...reason]
    .map((ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? " " : ch))
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, REASON_MAX);

export const applyLabel = (k: number): string => `Apply ${plural(k, "change")}`;
export const CHECK_BUTTON = "Check this schedule";
export const CHECK_AGAIN = "Check again";
export const UNDO_LABEL = "Undo";
export const appliedText = (k: number, v: number): string => `Applied ${plural(k, "change")} as version ${v}. Undo takes them all back.`;
export const CHECK_STALE = "The schedule changed since the check ran. Check again.";
/** The automatic correction's sentence (build-check.ts): the move, then what it fixed as a sentence of its own. */
export const autoText = (text: string, fixes: string): string => (fixes ? `${text} ${fixes.charAt(0).toUpperCase()}${fixes.slice(1)}.` : text);
/** 2026-11-23: after an automatic correction, the other suggestions the check had made for the version before it
 *  (`notKept`): they are not kept, and Check again reads version `v`. */
export const notKeptText = (n: number, v: number): string =>
  `${plural(n, "other suggestion")} ${n === 1 ? "was" : "were"} made before this change, so ${n === 1 ? "it was" : "they were"} cleared. Check again to look at version ${v}.`;

const WHY_TEXT: Record<BuildCheckWhy, string> = {
  review_only: "staff review only",
  no_key: "no model key is set",
  used_up: "today's model budget is used up",
  ask_limit: `you have reached Ask's limit of ${ASK_RATE_PER_HOUR} an hour, so try again later`,
  busy: "the model is busy, try again in a minute",
  engine: "the schedule engine did not answer",
  unreachable: "the model could not be reached",
  unreadable: "the model's answer could not be read",
  unsent: "a student's details could not be hidden from the model, so nothing was sent",
  too_large: "there is too much to check at once",
};
export const didNotRun = (why: BuildCheckWhy, hasReview = false): string =>
  `${hasReview ? "No AI suggestions" : "The check did not run"}: ${WHY_TEXT[why]}. The build is saved as it is.`;

/** The request a version applied from the check records (the plan record's `request`): no names, no IDs. */
export const planRequest = (k: number): string => `The check after the build: ${plural(k, "change")}`.slice(0, 300);
