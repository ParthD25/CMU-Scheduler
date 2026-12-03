// What an Ask undo did, in one line (round 9, QA D10): the undo is a new version, said plainly ("Undone, saved as
// version 3."), not "Undone 3 of 3 rows as v3". Pure, so node --test runs it; AskUndoButton re-exports it.
import type { AskUndoResult } from "./types";

/** One line (round 9, QA D10: say plainly that the undo is a new version): "Undone, saved as version 3." when every
 *  row came back; "Undone 2 of 3 rows, saved as version 7. 1 left (changed since)." when some stayed. */
export function undoneLine(res: AskUndoResult, rows: number): string {
  const saved = `saved as version ${res.versionNumber}`;
  if (!res.left.length && res.reverted >= rows) return `Undone, ${saved}.`;
  const head = `Undone ${res.reverted} of ${rows} row${rows === 1 ? "" : "s"}, ${saved}`;
  if (!res.left.length) return `${head}.`;
  const changedSince = res.left.every((l) => l.reason.startsWith("changed since"));
  return `${head}. ${res.left.length} left${changedSince ? " (changed since)" : ""}.`;
}
