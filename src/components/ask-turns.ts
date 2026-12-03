// The Ask drawer's conversation, kept outside React (round 8, QA A1): closing the drawer unmounts the box, an Apply
// moves the page to a new version and a live update does the same, and none of that should throw the chat away. One
// store per term and run (`${termId}/${runId}`); the boxes read it on mount and write it back on every change. The
// stores belong to one signed-in account: a different account in the same tab starts from nothing (askTurnsFor),
// and a term change forgets the other terms' chats (forgetAskTurnsExcept), since nothing here survives a reload anyway.
import type { AskPlan } from "@/lib/ask-plan";
import type { RoomPlan } from "@/lib/ask-rooms";
import type { AskSource } from "@/lib/ask-source";
import type { AskShortcut, AskShortcutScope } from "@/lib/ask-launcher";
import type { AskUndoResult } from "@/lib/types";
import type { RoomSheetOutcome } from "./AskRoomSheet";

/** Where an answer came from (the route's `source`, ask-source.ts): the schedule's own rules, a plan from the model's
 *  reading checked against them, or (issue #106) one from the model in this browser, checked the same way; and the
 *  model's own words, which nothing checked (review of PR 170, 2026-11-22). */
export type { AskSource };

export interface AskTurn {
  id: number;
  role: "you" | "ask";
  text: string;
  error?: boolean;
  plan?: AskPlan;
  /** The request this plan answers (the version's reason). */
  request?: string;
  source?: AskSource;
  shortcut?: AskShortcutScope & { kind: AskShortcut };
  applied?: { versionId: string; versionNumber: number; rows: number };
  /** The undo that took this plan back (from the card, or from a typed "undo" offer). */
  undone?: { versionNumber: number; reverted: number; left: AskUndoResult["left"] };
  /** A typed "undo" (2026-10-31): the Ask change it would take back, shown with its Undo button; `done` once used. */
  undoOffer?: { versionId: string; versionNumber: number; rows: number; done?: boolean };
  /** The rows an undo left as they were (shown under the undo's own turn). */
  left?: AskUndoResult["left"];
  /** A Room capacity workbook attached in Ask (2026-10-30): the file as sent to the engine, and what Apply / Undo did. */
  roomSheet?: { name: string; data: string; outcome: RoomSheetOutcome };
  /** A typed room edit (2026-11-05, "set HBH 1002 to 40 seats"): the server's card, and what Apply / Undo did. */
  roomPlan?: { plan: RoomPlan; outcome: RoomSheetOutcome };
}

export interface AskTurnsState {
  turns: AskTurn[];
  /** The newest plan not yet applied: a follow-up refines it. */
  lastPlan: AskPlan | null;
  /** Unticked rows, by plan id. */
  off: Record<string, Set<string>>;
  nextId: number;
}

const stores = new Map<string, AskTurnsState>();
let owner: string | null = null;

export const askTurnsKey = (termId: string, runId: string | null): string => `${termId}/${runId ?? "none"}`;

const empty = (): AskTurnsState => ({ turns: [], lastPlan: null, off: {}, nextId: 1 });

/** The chat for this term and run, for this account (another account's chats are dropped first). */
export function askTurnsFor(key: string, who: string | null): AskTurnsState {
  if (who !== owner) {
    stores.clear();
    owner = who;
  }
  return stores.get(key) ?? empty();
}

export function saveAskTurns(key: string, who: string | null, state: AskTurnsState): void {
  if (who !== owner) return;
  if (!state.turns.length && !state.lastPlan) stores.delete(key);
  else stores.set(key, state);
}

/** A term change: the other terms' chats go (sign-out has no hook here; the stores die with the tab anyway). */
export function forgetAskTurnsExcept(termId: string): void {
  for (const key of [...stores.keys()]) if (!key.startsWith(`${termId}/`)) stores.delete(key);
}

export function clearAskTurns(): void {
  stores.clear();
  owner = null;
}
