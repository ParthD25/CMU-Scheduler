// Pure (no Firebase; node:test, browser and server). Where each locked placement came from (2026-11-09).
//
// A stored row is [andrewId, course, sectionKey, locked] and stays that way: widening the tuple would break every
// stored version, the Python schedule reader (webapi.schedule_from_json) and the parity tests. The origin is kept
// beside it instead, in two places:
//   * the run's Master-locked pairs (store.ts createRun, gzipped on the run document, never sent to a page): the rows of
//     the run's first version that are locked at the section the Master sheet named (the dataset's masterSeed);
//   * each version's `lockOrigins`: pairKey → how a locked row that is NOT a Master lock got its lock ("hand", "ask",
//     "approval", "advisor", "reimport", "rebuild", "fire": a locked row the build's fire limit transferred to another
//     section of its course, EGM review 2026-11-11; since the owner's 2026-11-20 decision only a lock that is not the
//     Master sheet's own and was not saved with the room confirmed, room-keep.ts), carried from version to version and updated by every save that
//     locks, moves or unlocks a row (nextLockOrigins).
// A locked row at its Master section reads "master" whatever the map says; a locked row in neither reads null (a version
// saved before origins were recorded).

import type { Assignment } from "./types";

export type HeldLockOrigin = "hand" | "ask" | "approval" | "advisor" | "reimport" | "rebuild" | "fire";
export type LockOrigin = "master" | HeldLockOrigin;
// "advisor" (review finding): an advisor's own direct edit or revert, which is not an approved request
export const HELD_LOCK_ORIGINS: readonly HeldLockOrigin[] = ["hand", "ask", "approval", "advisor", "reimport", "rebuild", "fire"];

/** "aid|course": the pair's one spelling in lockOrigins and in a Master-lock confirmation (validator.ts pairKey). */
const keyOf = (andrewId: string, course: string) => `${andrewId}|${course}`;

/** The run's Master-locked rows as pairKey → the section the Master sheet named. */
export function masterLocksOf(rows: readonly (readonly [string, string, string])[] | null | undefined): Map<string, string> {
  return new Map((rows ?? []).map(([aid, course, key]) => [keyOf(aid, course), key]));
}

/** The rows of a run's first version that are Master-sheet locks: locked, and at the section the dataset's Master seed
 *  names for that student and course. Computed on the server from the stored seed, never taken from a page. */
export function masterLockedRows(assignments: readonly Assignment[], seed: readonly (readonly [string, string, string])[] | null | undefined): [string, string, string][] {
  if (!seed?.length) return [];
  const named = new Set(seed.map(([aid, course, key]) => `${keyOf(aid, course)}|${key}`));
  return assignments.filter((a) => a[3] && named.has(`${keyOf(a[0], a[1])}|${a[2]}`)).map((a) => [a[0], a[1], a[2]]);
}

/** Where the lock on one row came from: "master" (locked at the section the Master sheet named), the version's recorded
 *  origin, or null (not locked, or locked before origins were recorded). */
export function lockOriginOf(row: Readonly<Assignment>, master: ReadonlyMap<string, string>, origins: Readonly<Record<string, string>> | null | undefined): LockOrigin | null {
  if (!row[3]) return null;
  const p = keyOf(row[0], row[1]);
  if (master.get(p) === row[2]) return "master";
  const o = origins?.[p];
  return (HELD_LOCK_ORIGINS as readonly string[]).includes(o ?? "") ? (o as HeldLockOrigin) : null;
}

/** A save's lockOrigins: every locked row that is not a Master lock keeps the origin it had when the save left it where
 *  it was (same section, still locked); a row the save locked, or moved and kept locked, takes `origin`; an unlocked or
 *  dropped row leaves the map. `back` (a save that puts rows back, the Ask undo): a row it puts back locked at the
 *  section `back.assignments` had it locked in keeps the origin `back.origins` recorded for it. */
export function nextLockOrigins(
  before: readonly Assignment[],
  after: readonly Assignment[],
  baseOrigins: Readonly<Record<string, string>> | null | undefined,
  master: ReadonlyMap<string, string>,
  origin: HeldLockOrigin,
  back?: { assignments: readonly Assignment[]; origins: Readonly<Record<string, string>> | null | undefined },
): Record<string, HeldLockOrigin> {
  const was = new Map(before.map((a) => [keyOf(a[0], a[1]), a]));
  const then = new Map((back?.assignments ?? []).map((a) => [keyOf(a[0], a[1]), a]));
  const held = (o: string | undefined): o is HeldLockOrigin => !!o && (HELD_LOCK_ORIGINS as readonly string[]).includes(o);
  const out: Record<string, HeldLockOrigin> = {};
  for (const a of after) {
    if (!a[3]) continue;
    const p = keyOf(a[0], a[1]);
    if (master.get(p) === a[2]) continue;
    const b = was.get(p);
    const kept = b && b[3] && b[2] === a[2];
    const had = baseOrigins?.[p];
    if (kept) {
      if (held(had)) out[p] = had;
      continue;
    }
    const t = then.get(p);
    const earlier = t && t[3] && t[2] === a[2] ? back?.origins?.[p] : undefined;
    out[p] = held(earlier) ? earlier : origin;
  }
  return out;
}

/** PR 4a.1 review (2026-11-10): whether a locked row is a Master-sheet lock as a page can tell it, with no seed and no
 *  Master pairs (the server never sends those): the run records Master locks (Run.masterLocked), and the version records
 *  no other origin for the row (Version.lockOrigins holds every lock that is not the Master sheet's, from the first
 *  version of such a run on; an empty map is not stored). Anything else is "a locked placement", never "from the
 *  Master sheet". room-fix.ts words a room filled by locks with it. */
export function masterLockOnPage(row: Readonly<Assignment>, masterLocked: boolean | undefined, origins: Readonly<Record<string, string>> | null | undefined): boolean {
  if (!row[3] || !masterLocked) return false;
  const o = origins?.[keyOf(row[0], row[1])];
  return !(HELD_LOCK_ORIGINS as readonly string[]).includes(o ?? "");
}
