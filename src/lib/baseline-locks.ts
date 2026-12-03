// Issue #118, pure (no Firebase, safe for node:test): a hand move that puts a pair back into the section it had in the
// run's FIRST version restores that version's lock flag instead of locking it. Every hand move locks its pair "so a
// re-run keeps it"; without this a detour B -> C -> B left the row locked where the engine had put it, and the next
// build kept it fixed (engine.py keeps every base lock), quietly taking the seat out of rebalancing.
//
// The baseline is version 1 of the run (the engine build, a reimport, or a restore's copy, locks included): one
// immutable doc, so one cached read, and a rebuild's version 1 carries the locks it kept, so a detour on a kept lock
// still ends locked. Accepted edge: a lock set BY HAND after version 1 (Review's Lock) is cleared by a later detour
// back, because version 1 did not have it; the note says "lock cleared" and Lock is one click.

import { pairOf } from "./final-check";
import type { Assignment } from "./types";

export interface RestoredLock {
  student: string;
  course: string;
  /** the flag the baseline had, now saved */
  locked: boolean;
}

/**
 * `after` with the lock flag of every pair whose section changed in this save (or that was newly placed) and now sits
 * in its baseline section set to the baseline's flag. A pair the baseline never placed, a pair moved to another
 * section, and an untouched pair keep the caller's flag. `restored` lists every pair put back (its flag may already
 * have matched), so the note can say "lock kept" for a row that was locked before the detour.
 */
export function restoreBaselineLocks(
  baseline: readonly Assignment[],
  before: readonly Assignment[],
  after: readonly Assignment[],
): { assignments: Assignment[]; restored: RestoredLock[] } {
  const base = new Map(baseline.map((r) => [pairOf(r[0], r[1]), r]));
  const was = new Map(before.map((r) => [pairOf(r[0], r[1]), r]));
  const restored: RestoredLock[] = [];
  const assignments = after.map((r): Assignment => {
    const k = pairOf(r[0], r[1]);
    const b = base.get(k);
    const w = was.get(k);
    if (!b || (w && w[2] === r[2]) || b[2] !== r[2]) return r;
    restored.push({ student: r[0], course: r[1], locked: b[3] });
    return [r[0], r[1], r[2], b[3]];
  });
  return { assignments, restored };
}

/** The words added to the version note: "; moved back; lock cleared" (or "lock kept" when the baseline was locked; a
 *  swap that puts two pairs back with different baseline flags says "locks restored", the audit's locksRestored has each). */
export const movedBackNote = (restored: readonly RestoredLock[]): string => {
  if (!restored.length) return "";
  const kept = restored.filter((r) => r.locked).length;
  return `; moved back; ${kept === restored.length ? "lock kept" : kept === 0 ? "lock cleared" : "locks restored"}`;
};
