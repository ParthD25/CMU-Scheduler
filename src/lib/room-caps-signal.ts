// PR 4a review finding 2 (2026-11-10): the room capacities saved on the Rooms page (or Ask's room sheet) in this tab, as
// the save's answer carries them, told to whoever reads a run's seats from them (AppProvider's run data), so Results,
// Exports and Review read a room lowered a moment ago without a reload. Another tab or person's change is read again
// when the term is opened. PR #141 post-merge: the Rooms page's seats in effect are an override, else the Room capacity
// sheet, so a save that returns `roomSheet` (GET, Remove) is passed through too; a capacity-only answer leaves the
// sheet the tab already holds. PR #153: a Room capacity workbook saved on Upload passes `sheet` and leaves `caps`
// undefined, so the tab keeps the overrides it already read.
import type { RoomCap, RoomSheet } from "./types";

export type SeatsSheet = Pick<RoomSheet, "rooms"> | RoomSheet | null;
type Listener = (termId: string, caps: RoomCap[] | undefined, sheet?: SeatsSheet) => void;
const listeners = new Set<Listener>();

/** Listen for saved capacities; the answer stops listening. */
export function onRoomCapsSaved(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** A save's answer: the workspace's capacities as they now are, saved from term `termId`. `caps` undefined: the tab
 *  keeps the overrides it already read. `sheet` undefined: the tab keeps the rooms on file it already read; null or a
 *  list: those rooms on file. */
export function roomCapsSaved(termId: string, caps?: readonly RoomCap[], sheet?: SeatsSheet): void {
  for (const fn of listeners) fn(termId, caps ? [...caps] : undefined, sheet);
}
